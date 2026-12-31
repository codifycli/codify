import { createRemoteJWKSet, decodeJwt, errors, jwtVerify } from 'jose';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { config } from '../config.js';
import { chalk } from '../ui/palette.js';

interface Credentials {
  accessToken: string;
  email: string;
  userId: string;
  expiry: number;
}

const PROJECT_JWKS = createRemoteJWKSet(
  new URL(`${config.supabaseUrl}/auth/v1/.well-known/jwks.json`)
)

export class LoginHelper {
  private static instance: LoginHelper;

  private constructor(
    public isLoggedIn: boolean,
    public credentials?: Credentials,
    /** There is a login, but its token is too old to use */
    public isExpired = false,
  ) {};

  static async load(): Promise<LoginHelper> {
    if (LoginHelper.instance) {
      return LoginHelper.instance;
    }

    const credentials = await LoginHelper.read();
    if (credentials === 'expired') {
      LoginHelper.instance = new LoginHelper(false, undefined, true);
      return LoginHelper.instance;
    }

    if (!credentials) {
      LoginHelper.instance = new LoginHelper(false);
      return LoginHelper.instance;
    }

    LoginHelper.instance = new LoginHelper(true, credentials);
    return LoginHelper.instance;
  }

  /** Reads the credentials file again (ex: `codify login` ran in another terminal since) */
  static async reload(): Promise<LoginHelper> {
    const credentials = await LoginHelper.read();
    if (credentials && credentials !== 'expired' && this.instance) {
      this.instance.isLoggedIn = true;
      this.instance.isExpired = false;
      this.instance.credentials = credentials;
    }

    return LoginHelper.load();
  }

  /**
   * Runs started from the dashboard send the token of the person signed in there (`accessToken` in the values file),
   * so saved variables and secrets resolve even when this CLI isn't logged in (the desktop app never runs `codify
   * login`), its login expired, or it is logged in as someone else. Kept in memory for this run only, never saved. A
   * valid login of the same user is kept (it lasts longer). An invalid token is ignored.
   */
  static async useRunLogin(accessToken: string): Promise<LoginHelper> {
    const current = await LoginHelper.load();

    let credentials: Credentials;
    try {
      await LoginHelper.verifyProjectJWT(accessToken);
      credentials = LoginHelper.decodeToken(accessToken);
    } catch {
      return current;
    }

    if (current.isLoggedIn && current.credentials?.userId === credentials.userId) {
      return current;
    }

    current.isLoggedIn = true;
    current.isExpired = false;
    current.credentials = credentials;
    return current;
  }

  static get(): LoginHelper | undefined {
    return LoginHelper.instance;
  }

  static async save(accessToken: string, options: { quiet?: boolean } = {}) {
    const credentialsPath = path.join(os.homedir(), '.codify', 'credentials.json');
    if (!options.quiet) console.log(chalk.green(`Saving credentials to ${credentialsPath}`));

    await fs.mkdir(path.dirname(credentialsPath), { recursive: true });
    await fs.writeFile(credentialsPath, JSON.stringify({ accessToken }));

    this.instance.isLoggedIn = true;
    this.instance.isExpired = false;
    this.instance.credentials = LoginHelper.decodeToken(accessToken);
  }

  static async logout() {
    try {
      const credentialsPath = path.join(os.homedir(), '.codify', 'credentials.json');
      await fs.rm(credentialsPath);
    } catch {}

    this.instance.isLoggedIn = false;
    this.instance.isExpired = false;
    this.instance.credentials = undefined;
  }

  private static async read(): Promise<'expired' | Credentials | undefined> {
    const credentialsPath = path.join(os.homedir(), '.codify', 'credentials.json');
    try {
      const credentialsStr = await fs.readFile(credentialsPath, 'utf8');
      const { accessToken } = JSON.parse(credentialsStr);

      await LoginHelper.verifyProjectJWT(accessToken);
      return LoginHelper.decodeToken(accessToken);
    } catch (error) {
      return error instanceof errors.JWTExpired ? 'expired' : undefined;
    }
  }

  private static async verifyProjectJWT(jwt: string) {
    return jwtVerify(jwt, PROJECT_JWKS)
  }

  private static decodeToken(jwt: string): Credentials {
    const decoded = decodeJwt(jwt);

    return {
      accessToken: jwt,
      email: decoded.email as string,
      userId: decoded.sub!,
      expiry: decoded.exp!,
    }
  }
}
