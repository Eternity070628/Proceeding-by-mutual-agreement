import 'dotenv/config';

export interface ServerConfig {
  port: number;
  host: string;
  jwtSecret: string;
  dbPath: string;
  llmMode: 'external' | 'rule-engine';
  searchEnabled: boolean;
  amapEnabled: boolean;
  wsHeartbeatMs: number;
}

/**
 * Loads server configuration from environment variables with safe local defaults.
 * Never exposes external API keys in public status payloads.
 */
export function loadServerConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  const portRaw = Number(process.env.PORT ?? '4000');
  const port = Number.isFinite(portRaw) && portRaw >= 0 ? portRaw : 4000;
  const host = process.env.HOST?.trim() || '0.0.0.0';
  const jwtSecret =
    process.env.JWT_SECRET?.trim() || 'agree-then-go-dev-secret-change-in-production';
  const dbPath = process.env.DB_PATH?.trim() || './data/agree-then-go.db';

  const hasLlmKey = Boolean(process.env.DEEPSEEK_API_KEY?.trim() || process.env.LLM_API_KEY?.trim());
  const searchEnabled = Boolean(process.env.TAVILY_API_KEY?.trim());
  const amapEnabled = Boolean(process.env.AMAP_WEB_SERVICE_KEY?.trim());

  return {
    port,
    host,
    jwtSecret,
    dbPath,
    llmMode: hasLlmKey ? 'external' : 'rule-engine',
    searchEnabled,
    amapEnabled,
    wsHeartbeatMs: 25_000,
    ...overrides,
  };
}
