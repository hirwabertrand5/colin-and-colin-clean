import { isCompletedMatter } from './matterLifecycle';
export const perActionQuality = (matter: any) => matter?.caseManagement?.qualityScoringMode === 'per-action';
export const qualityNumber = (value: unknown): number | null => value !== null && value !== undefined && value !== '' && typeof value !== 'boolean'
  && Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 100 ? Number(value) : null;
export const actionQuality = (matter: any, key: string): number | null => qualityNumber(
  (matter?.caseManagement?.keyActionQualityScores || []).find((row: any) => row.stepKey === key)?.score);
export function caseQuality(matter: any, keys?: string[]) {
  if (!perActionQuality(matter)) return qualityNumber(matter?.caseManagement?.qualityScore);
  const scores = (matter?.caseManagement?.keyActionQualityScores || []).filter((row: any) => !keys || keys.includes(row.stepKey))
    .map((row: any) => qualityNumber(row.score)).filter((score: any): score is number => score !== null);
  return scores.length ? Math.round(scores.reduce((a: number, b: number) => a + b, 0) / scores.length * 10) / 10 : null;
}
export const initialQualityMode = (matter: any, workflow?: any) => isCompletedMatter(matter) || workflow?.status === 'Completed' ? 'legacy' : 'per-action';
