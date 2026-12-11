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

export enum Shell {
  ZSH = 'zsh',
  BASH = 'bash',
  SH = 'sh',
  KSH = 'ksh',
  CSH = 'csh',
  FISH = 'fish',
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
    return shellFromPath(process.env.SHELL);
  },

  getPrimaryShellRc(): string {
    return this.getShellRcFiles()[0];
  },

  getShellRcFiles(): string[] {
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


  async getLinuxDistro(): Promise<LinuxDistro | undefined> {
    for (const candidate of ['/etc/os-release', '/usr/lib/os-release']) {
      let osRelease: string;
      try {
        osRelease = await fs.readFile(candidate, 'utf8');
      } catch {
        continue;
      }
      for (const line of osRelease.split('\n')) {
        if (line.startsWith('ID=')) {
          const distroId = line.slice(3).trim().replaceAll('"', '');
          return Object.values(LinuxDistro).includes(distroId as LinuxDistro) ? distroId as LinuxDistro : undefined;
        }
      }
    }

    return undefined;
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
   * Whether a resource that declares `distros` (its `linuxDistros`, which may name families like debian-based) runs on
   * the `current` distribution. Nothing declared, or a distribution that isn't known, means it does.
   */
  supportsDistro(distros: LinuxDistro[] | undefined, current: LinuxDistro | undefined): boolean {
    if (!distros || distros.length === 0 || !current) {
      return true;
    }

    return distros.some((d) => this.distroMatchesCurrent(d, current));
  },

  distroMatchesCurrent(filter: LinuxDistro, current: LinuxDistro): boolean {
    if (filter === LinuxDistro.DEBIAN_BASED) {
      return DEBIAN_BASED_DISTROS.includes(current);
    }

    if (filter === LinuxDistro.RPM_BASED) {
      return RPM_BASED_DISTROS.includes(current);
    }

    return filter === current;
  }
};



