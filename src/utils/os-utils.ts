import { LinuxDistro, ResourceOs } from '@codifycli/schemas';
import * as fsSync from 'node:fs';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const DEBIAN_BASED_DISTROS: LinuxDistro[] = [
  LinuxDistro.DEBIAN,
  LinuxDistro.UBUNTU,
  LinuxDistro.MINT,
  LinuxDistro.POP_OS,
  LinuxDistro.ELEMENTARY_OS,
  LinuxDistro.KALI,
];

const RPM_BASED_DISTROS: LinuxDistro[] = [
  LinuxDistro.FEDORA,
  LinuxDistro.CENTOS,
  LinuxDistro.RHEL,
  LinuxDistro.AMAZON_LINUX,
  LinuxDistro.OPENSUSE,
  LinuxDistro.SUSE,
];

const ARCH_BASED_DISTROS: LinuxDistro[] = [
  LinuxDistro.ARCH,
  LinuxDistro.MANJARO,
  LinuxDistro.ENDEAVOUROS,
  LinuxDistro.CACHYOS,
  LinuxDistro.GARUDA,
];

/**
 * The family filters and the os-release `ID_LIKE` values that also put a distro in them, so derivatives the schemas
 * don't list (Artix, Zorin, Rocky...) still match: their ID_LIKE names the distro they are built on.
 */
const DISTRO_FAMILIES: Partial<Record<LinuxDistro, { distros: LinuxDistro[]; idLike: string[] }>> = {
  [LinuxDistro.ARCH_BASED]: { distros: ARCH_BASED_DISTROS, idLike: ['arch'] },
  [LinuxDistro.DEBIAN_BASED]: { distros: DEBIAN_BASED_DISTROS, idLike: ['debian', 'ubuntu'] },
  [LinuxDistro.RPM_BASED]: { distros: RPM_BASED_DISTROS, idLike: ['fedora', 'rhel', 'centos', 'suse', 'opensuse'] },
};

/** The fields of /etc/os-release that identify the distro. */
export interface OsRelease {
  /** `ID=`: arch, endeavouros, ubuntu... (any value, also ones `LinuxDistro` doesn't list) */
  id?: string;
  /** `ID_LIKE=`: the distros it is based on, ex: ["arch"] on EndeavourOS, ["ubuntu", "debian"] on Mint */
  idLike: string[];
}

function osReleaseValue(line: string, prefix: string): string {
  return line.slice(prefix.length).trim().replaceAll(/^["']|["']$/g, '').toLowerCase();
}

export function parseOsRelease(contents: string): OsRelease {
  const result: OsRelease = { idLike: [] };
  for (const rawLine of contents.split('\n')) {
    const line = rawLine.trim();
    if (line.startsWith('ID=')) {
      result.id = osReleaseValue(line, 'ID=') || undefined;
    } else if (line.startsWith('ID_LIKE=')) {
      result.idLike = osReleaseValue(line, 'ID_LIKE=').split(/\s+/).filter(Boolean);
    }
  }

  return result;
}

export enum Shell {
  ZSH = 'zsh',
  BASH = 'bash',
  SH = 'sh',
  KSH = 'ksh',
  CSH = 'csh',
  FISH = 'fish',
  /** Windows PowerShell 5.1 (powershell.exe), the shell Codify runs commands in on Windows */
  POWERSHELL = 'powershell',
}
const SHELLS_BY_NAME: Record<string, Shell> = {
  ash: Shell.SH,
  bash: Shell.BASH,
  csh: Shell.CSH,
  dash: Shell.SH,
  fish: Shell.FISH,
  ksh: Shell.KSH,
  mksh: Shell.KSH,
  pdksh: Shell.KSH,
  sh: Shell.SH,
  tcsh: Shell.CSH,
  zsh: Shell.ZSH,
};

/** Windows 11 kept the 10.0 version number: it starts at build 22000 */
const WINDOWS_11_BUILD = 22_000;

export interface WindowsVersion {
  /** Windows 10 or Windows 11 */
  name: string;
  /** 10.0.22631 */
  release: string;
  build: number;
}

/** The Windows version from `os.release()` (10.0.22631): the build number tells Windows 10 and 11 apart */
export function windowsVersion(release = os.release()): WindowsVersion {
  const build = Number(release.split('.')[2]) || 0;
  return { build, name: build >= WINDOWS_11_BUILD ? 'Windows 11' : 'Windows 10', release };
}

/**
 * The shell of a path like /opt/homebrew/bin/fish. Matches the file name exactly: fish, csh and ksh all end with "sh".
 */
export function shellFromPath(shellPath: string | undefined): Shell | undefined {
  if (!shellPath) {
    return undefined;
  }

  // Login shells can show up as "-zsh"
  const name = path.basename(shellPath.trim()).replace(/^-/, '');
  return SHELLS_BY_NAME[name];
}

export const OsUtils = {
  getUser(): string {
    return os.userInfo().username;
  },

  getOs(): ResourceOs {
    if (OsUtils.isMacOS()) {
      return ResourceOs.MACOS;
    }

    if (OsUtils.isLinux()) {
      return ResourceOs.LINUX;
    }

    if (OsUtils.isWindows()) {
      return ResourceOs.WINDOWS;
    }

    throw new Error('Unsupported operating system');
  },

  getSystemInfo() {
    return {
      os: os.type(),
      shell: this.getShell(),
    }
  },

  isMacOS(): boolean {
    return os.platform() === 'darwin';
  },

  isLinux(): boolean {
    return os.platform() === 'linux';
  },

  isWindows(): boolean {
    return os.platform() === 'win32'
  },

  getShell(): Shell | undefined {
    // Codify runs commands in Windows PowerShell on Windows, whatever shell it was started from
    if (OsUtils.isWindows()) {
      return Shell.POWERSHELL;
    }

    return shellFromPath(process.env.SHELL);
  },

  getPrimaryShellRc(): string {
    return this.getShellRcFiles()[0];
  },

  getShellRcFiles(): string[] {
    if (OsUtils.isWindows()) {
      return powerShellProfiles();
    }

    const shell = shellFromPath(process.env.SHELL || os.userInfo().shell || '');
    const homeDir = os.homedir();

    switch (shell) {
      case Shell.ZSH: {
        return [
          path.join(homeDir, '.zshrc'),
          path.join(homeDir, '.zprofile'),
          path.join(homeDir, '.zshenv'),
        ];
      }

      case Shell.SH: {
        return [path.join(homeDir, '.profile')];
      }

      case Shell.KSH: {
        return [
          path.join(homeDir, '.profile'),
          path.join(homeDir, '.kshrc'),
        ];
      }

      case Shell.CSH: {
        return [
          path.join(homeDir, '.cshrc'),
          path.join(homeDir, '.login'),
          path.join(homeDir, '.logout'),
        ];
      }

      case Shell.FISH: {
        return [path.join(homeDir, '.config/fish/config.fish')];
      }

      default: {
        // bash, and bash-style files for unknown shells. Linux typically uses .bashrc, macOS uses .bash_profile
        return OsUtils.isLinux()
          ? [path.join(homeDir, '.bashrc'), path.join(homeDir, '.bash_profile'), path.join(homeDir, '.profile')]
          : [path.join(homeDir, '.bash_profile'), path.join(homeDir, '.bashrc'), path.join(homeDir, '.profile')];
      }
    }
  },


  /** The `ID` and `ID_LIKE` of /etc/os-release (or /usr/lib/os-release), undefined when neither can be read. */
  async getOsRelease(): Promise<OsRelease | undefined> {
    for (const candidate of ['/etc/os-release', '/usr/lib/os-release']) {
      try {
        return parseOsRelease(await fs.readFile(candidate, 'utf8'));
      } catch {
        continue;
      }
    }

    return undefined;
  },

  /** The os-release `ID` when it is a `LinuxDistro`. Use `getOsRelease` and `distroMatches` for families. */
  async getLinuxDistro(): Promise<LinuxDistro | undefined> {
    const id = (await this.getOsRelease())?.id;
    return id && (Object.values(LinuxDistro) as string[]).includes(id) ? id as LinuxDistro : undefined;
  },
  async isUbuntu(): Promise<boolean> {
    return (await this.getLinuxDistro()) === LinuxDistro.UBUNTU;
  },

  async isDebian(): Promise<boolean> {
    return (await this.getLinuxDistro()) === LinuxDistro.DEBIAN;
  },

  async isArch(): Promise<boolean> {
    return (await this.getLinuxDistro()) === LinuxDistro.ARCH;
  },

  async isCentOS(): Promise<boolean> {
    return (await this.getLinuxDistro()) === LinuxDistro.CENTOS;
  },

  async isFedora(): Promise<boolean> {
    return (await this.getLinuxDistro()) === LinuxDistro.FEDORA;
  },

  async isRHEL(): Promise<boolean> {
    return (await this.getLinuxDistro()) === LinuxDistro.RHEL;
  },

  isDebianBased(): boolean {
    return fsSync.existsSync('/etc/debian_version');
  },

  isRedhatBased(): boolean {
    return fsSync.existsSync('/etc/redhat-release');
  },

  /**
   * Whether a `distro` filter value matches the machine: its own id, or a family (`arch-based`, `debian-based`,
   * `rpm-based`) that contains the id or one of the `ID_LIKE` distros.
   */
  distroMatches(filter: LinuxDistro, current: OsRelease): boolean {
    if (filter === current.id) {
      return true;
    }

    const family = DISTRO_FAMILIES[filter];
    if (!family) {
      return false;
    }

    return (current.id !== undefined && (family.distros as string[]).includes(current.id))
      || current.idLike.some((like) => family.idLike.includes(like));
  },

  /**
   * Whether a resource that declares `distros` (its `linuxDistros`, which may name families like debian-based) runs on
   * the `current` distribution, through `distroMatches`. Nothing declared, or a distribution Codify can't read, means
   * it does.
   */
  supportsDistro(distros: LinuxDistro[] | undefined, current: OsRelease | undefined): boolean {
    if (!distros || distros.length === 0 || !current?.id) {
      return true;
    }

    return distros.some((d) => this.distroMatches(d, current));
  },

  distroMatchesCurrent(filter: LinuxDistro, current: LinuxDistro): boolean {
    return this.distroMatches(filter, { id: current, idLike: [] });
  }
};

/**
 * The current user's PowerShell profiles on Windows: Windows PowerShell 5.1, then PowerShell 7. They are in the
 * Documents folder, which OneDrive can move (`Documents` under %OneDrive%): the one with a profile folder wins, else
 * the first that exists.
 */
export function powerShellProfiles(home = os.homedir(), env: NodeJS.ProcessEnv = process.env): string[] {
  const candidates = [env.OneDrive && path.join(env.OneDrive, 'Documents'), path.join(home, 'Documents')]
    .filter((dir): dir is string => Boolean(dir));
  const documents = candidates.find((dir) => fsSync.existsSync(path.join(dir, 'WindowsPowerShell'))
    || fsSync.existsSync(path.join(dir, 'PowerShell')))
    ?? candidates.find((dir) => fsSync.existsSync(dir))
    ?? candidates.at(-1)!;
  return [
    path.join(documents, 'WindowsPowerShell', 'Microsoft.PowerShell_profile.ps1'),
    path.join(documents, 'PowerShell', 'Microsoft.PowerShell_profile.ps1'),
  ];
}
