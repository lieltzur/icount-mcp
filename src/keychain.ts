import { spawn } from "node:child_process";

export const DEFAULT_KEYCHAIN_TARGET = "icount-mcp";

export interface CommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type CommandRunner = (
  command: string,
  args: string[],
  options: {
    stdin?: string;
    env?: NodeJS.ProcessEnv;
  },
) => Promise<CommandResult>;

export function defaultCommandRunner(
  command: string,
  args: string[],
  options: { stdin?: string; env?: NodeJS.ProcessEnv },
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: options.env ?? process.env,
      windowsHide: true,
    });

    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });

    if (options.stdin !== undefined) {
      child.stdin.write(options.stdin, "utf8");
    }
    child.stdin.end();
  });
}

/**
 * C# P/Invoke wrapper over advapi32.dll (CredReadW / CredWriteW / CredDeleteW)
 * passed via PowerShell stdin so target names and secrets NEVER appear in argv.
 */
const WINDOWS_CRED_HELPER_CS = `
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class WinCredHelper {
  private const uint CRED_TYPE_GENERIC = 1;
  private const uint CRED_PERSIST_LOCAL_MACHINE = 2;

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public long LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  private static extern bool CredReadW(string target, uint type, uint flags, out IntPtr credentialPtr);

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  private static extern bool CredWriteW([In] ref CREDENTIAL userCredential, [In] uint flags);

  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  private static extern bool CredDeleteW(string target, uint type, uint flags);

  [DllImport("advapi32.dll", SetLastError = true)]
  private static extern void CredFree([In] IntPtr cred);

  public static string Read(string target) {
    IntPtr credPtr;
    if (!CredReadW(target, CRED_TYPE_GENERIC, 0, out credPtr)) {
      int err = Marshal.GetLastWin32Error();
      if (err == 1168) return null; // ERROR_NOT_FOUND
      throw new InvalidOperationException("CredReadW failed with Win32 error " + err);
    }
    try {
      CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(credPtr, typeof(CREDENTIAL));
      if (cred.CredentialBlob == IntPtr.Zero || cred.CredentialBlobSize == 0) {
        return "";
      }
      byte[] bytes = new byte[cred.CredentialBlobSize];
      Marshal.Copy(cred.CredentialBlob, bytes, 0, (int)cred.CredentialBlobSize);
      return Encoding.Unicode.GetString(bytes);
    } finally {
      CredFree(credPtr);
    }
  }

  public static void Write(string target, string userName, string secret) {
    byte[] bytes = Encoding.Unicode.GetBytes(secret);
    IntPtr blob = Marshal.AllocCoTaskMem(bytes.Length);
    try {
      Marshal.Copy(bytes, 0, blob, bytes.Length);
      CREDENTIAL cred = new CREDENTIAL();
      cred.Type = CRED_TYPE_GENERIC;
      cred.TargetName = target;
      cred.UserName = userName;
      cred.CredentialBlobSize = (uint)bytes.Length;
      cred.CredentialBlob = blob;
      cred.Persist = CRED_PERSIST_LOCAL_MACHINE;
      cred.Comment = "iCount API v3 Bearer token (managed by icount-mcp)";
      if (!CredWriteW(ref cred, 0)) {
        int err = Marshal.GetLastWin32Error();
        throw new InvalidOperationException("CredWriteW failed with Win32 error " + err);
      }
    } finally {
      Marshal.FreeCoTaskMem(blob);
    }
  }

  public static bool Delete(string target) {
    if (!CredDeleteW(target, CRED_TYPE_GENERIC, 0)) {
      int err = Marshal.GetLastWin32Error();
      if (err == 1168) return false; // ERROR_NOT_FOUND
      throw new InvalidOperationException("CredDeleteW failed with Win32 error " + err);
    }
    return true;
  }
}
`;

function buildWindowsPsScript(action: "read" | "write" | "delete"): string {
  const escaped = WINDOWS_CRED_HELPER_CS.replace(/'/g, "''");
  const base = [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    `Add-Type -TypeDefinition '${escaped}'`,
    "$target = $env:ICOUNT_CRED_TARGET",
    "if ([string]::IsNullOrWhiteSpace($target)) { throw 'Missing ICOUNT_CRED_TARGET' }",
  ];

  if (action === "read") {
    base.push(
      "$val = [WinCredHelper]::Read($target)",
      "if ($null -eq $val) { exit 3 }",
      "[Console]::Out.Write($val)",
    );
  } else if (action === "write") {
    base.push(
      "$secret = $env:ICOUNT_CRED_SECRET",
      "if ([string]::IsNullOrWhiteSpace($secret)) { throw 'Missing ICOUNT_CRED_SECRET' }",
      "[WinCredHelper]::Write($target, 'icount-api', $secret)",
    );
  } else {
    base.push(
      "$deleted = [WinCredHelper]::Delete($target)",
      "if (-not $deleted) { exit 3 }",
    );
  }

  return `${base.join("\n")}\n`;
}

function encodePowerShellScript(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

export interface KeychainOptions {
  platform?: NodeJS.Platform;
  runner?: CommandRunner;
}

export function validateTargetName(target: string): string {
  const trimmed = target.trim();
  if (!trimmed || trimmed.length > 200 || /[\r\n\0]/.test(trimmed)) {
    throw new Error("Invalid keychain target name.");
  }
  return trimmed;
}

export async function readKeychainSecret(
  target: string,
  opts: KeychainOptions = {},
): Promise<string | null> {
  const safeTarget = validateTargetName(target);
  const platform = opts.platform ?? process.platform;
  const runner = opts.runner ?? defaultCommandRunner;

  if (platform === "win32") {
    const res = await runner(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        encodePowerShellScript(buildWindowsPsScript("read")),
      ],
      {
        env: { ...process.env, ICOUNT_CRED_TARGET: safeTarget },
      },
    );
    if (res.code === 3) return null;
    if (res.code !== 0) {
      throw new Error(
        `Windows Credential Manager read failed (exit ${res.code}): ${res.stderr.trim() || "unknown error"}`,
      );
    }
    return res.stdout.trim() || null;
  }

  if (platform === "darwin") {
    const res = await runner(
      "security",
      ["find-generic-password", "-s", safeTarget, "-a", "icount-api", "-w"],
      {},
    );
    if (res.code === 44) return null; // errSecItemNotFound
    if (res.code !== 0) {
      throw new Error(
        `macOS Keychain read failed (exit ${res.code}): ${res.stderr.trim() || "unknown error"}`,
      );
    }
    return res.stdout.trim() || null;
  }

  const res = await runner(
    "secret-tool",
    ["lookup", "service", safeTarget, "account", "icount-api"],
    {},
  );
  if (res.code === 1 && !res.stderr.trim()) return null;
  if (res.code !== 0) {
    throw new Error(
      `Linux Secret Service read failed (exit ${res.code}): ${res.stderr.trim() || "unknown error"}`,
    );
  }
  return res.stdout.trim() || null;
}

export async function writeKeychainSecret(
  target: string,
  secret: string,
  opts: KeychainOptions = {},
): Promise<void> {
  const safeTarget = validateTargetName(target);
  const trimmedSecret = secret.trim();
  if (!trimmedSecret) {
    throw new Error("Token cannot be empty.");
  }
  const platform = opts.platform ?? process.platform;
  const runner = opts.runner ?? defaultCommandRunner;

  if (platform === "win32") {
    const res = await runner(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        encodePowerShellScript(buildWindowsPsScript("write")),
      ],
      {
        env: {
          ...process.env,
          ICOUNT_CRED_TARGET: safeTarget,
          ICOUNT_CRED_SECRET: trimmedSecret,
        },
      },
    );
    if (res.code !== 0) {
      throw new Error(
        `Windows Credential Manager write failed (exit ${res.code}): ${res.stderr.trim() || "unknown error"}`,
      );
    }
    return;
  }

  if (platform === "darwin") {
    const res = await runner(
      "security",
      ["add-generic-password", "-U", "-s", safeTarget, "-a", "icount-api", "-w", trimmedSecret],
      {},
    );
    if (res.code !== 0) {
      throw new Error(
        `macOS Keychain write failed (exit ${res.code}): ${res.stderr.trim() || "unknown error"}`,
      );
    }
    return;
  }

  const res = await runner(
    "secret-tool",
    ["store", "--label", `iCount API Token (${safeTarget})`, "service", safeTarget, "account", "icount-api"],
    { stdin: trimmedSecret },
  );
  if (res.code !== 0) {
    throw new Error(
      `Linux Secret Service write failed (exit ${res.code}): ${res.stderr.trim() || "unknown error"}`,
    );
  }
}

export async function deleteKeychainSecret(
  target: string,
  opts: KeychainOptions = {},
): Promise<boolean> {
  const safeTarget = validateTargetName(target);
  const platform = opts.platform ?? process.platform;
  const runner = opts.runner ?? defaultCommandRunner;

  if (platform === "win32") {
    const res = await runner(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        encodePowerShellScript(buildWindowsPsScript("delete")),
      ],
      {
        env: { ...process.env, ICOUNT_CRED_TARGET: safeTarget },
      },
    );
    if (res.code === 3) return false;
    if (res.code !== 0) {
      throw new Error(
        `Windows Credential Manager delete failed (exit ${res.code}): ${res.stderr.trim() || "unknown error"}`,
      );
    }
    return true;
  }

  if (platform === "darwin") {
    const res = await runner(
      "security",
      ["delete-generic-password", "-s", safeTarget, "-a", "icount-api"],
      {},
    );
    if (res.code === 44) return false;
    if (res.code !== 0) {
      throw new Error(
        `macOS Keychain delete failed (exit ${res.code}): ${res.stderr.trim() || "unknown error"}`,
      );
    }
    return true;
  }

  const res = await runner(
    "secret-tool",
    ["clear", "service", safeTarget, "account", "icount-api"],
    {},
  );
  if (res.code !== 0) {
    throw new Error(
      `Linux Secret Service delete failed (exit ${res.code}): ${res.stderr.trim() || "unknown error"}`,
    );
  }
  return true;
}
