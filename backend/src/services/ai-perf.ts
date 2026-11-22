export type AiPerfContext = {
  requestId: string;
  startedAt: number;
  stages: Record<string, number>;
};

export function recordAiPerf(
  context: AiPerfContext | undefined,
  stage: string,
  durationMs: number,
) {
  if (!context) return;
  context.stages[stage] = Math.round(((context.stages[stage] ?? 0) + durationMs) * 10) / 10;
}
