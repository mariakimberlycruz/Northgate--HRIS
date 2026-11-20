export type SecretsProvider = "env" | "azure-key-vault" | "aws-secrets-manager";

export interface SecretsAdapter {
  get(name: string): Promise<string>;
}

/** `env` is for local development only. Cloud providers are added in later blocks. */
export function createSecrets(
  provider: SecretsProvider,
  env: Record<string, string | undefined> = process.env,
): SecretsAdapter {
  if (provider !== "env") {
    throw new Error(`SecretsAdapter provider "${provider}" is not implemented yet`);
  }
  return {
    async get(name) {
      const value = env[name];
      if (value === undefined || value === "") {
        throw new Error(`Secret "${name}" is not set`);
      }
      return value;
    },
  };
}
