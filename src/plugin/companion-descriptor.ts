export interface AntidianMcpServerDescriptor {
  name: string;
  url: string;
  headers?: Array<{ name: string; value: string }>;
  description?: string;
  version?: string;
  running: boolean;
  status: "running" | "stopped";
  error?: string;
}

export interface AntidianMcpDescriptorInput {
  running: boolean;
  host: string;
  port: number;
  authToken?: string;
  description?: string;
  version?: string;
  error?: string;
}

export function buildAntidianMcpServerDescriptor(
  input: AntidianMcpDescriptorInput,
): AntidianMcpServerDescriptor {
  const token = input.authToken?.trim() ?? "";
  return {
    name: "excalidraw",
    url: `http://${input.host}:${input.port}/mcp`,
    ...(token
      ? { headers: [{ name: "Authorization", value: `Bearer ${token}` }] }
      : {}),
    ...(input.description ? { description: input.description } : {}),
    ...(input.version ? { version: input.version } : {}),
    running: input.running,
    status: input.running ? "running" : "stopped",
    ...(!input.running && input.error ? { error: input.error } : {}),
  };
}
