import crypto from 'node:crypto';

/**
 * A single bound identity tuple for one trusted evidence record.
 * All values are derived by the host; the isolated worker can never choose them.
 */
export interface EvidenceIdentity {
  task: string;
  attempt: number;
  source: string;
  candidate: string;
  evaluator: string;
  image: string;
  seed: number;
}

export interface EvidenceIdentityInput {
  taskId?: string;
  attempt?: number;
  sourceSha?: string;
  html: string;
  seed: number;
  isolated: boolean;
  image?: string;
}

const sha = (value: string) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');

export function evidenceIdentity(input: EvidenceIdentityInput): EvidenceIdentity {
  const candidate = sha(input.html);
  const source = input.sourceSha && /^[a-f0-9]{64}$/.test(input.sourceSha) ? input.sourceSha : candidate;
  const image = input.isolated ? input.image ?? '' : 'none';
  const evaluator = input.isolated
    ? 'docker:' + sha(image)
    : 'development-chromium';
  return {
    task: input.taskId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.taskId)
      ? input.taskId : 'playtest',
    attempt: Number.isSafeInteger(input.attempt) && (input.attempt as number) >= 0 ? (input.attempt as number) : 1,
    source,
    candidate,
    evaluator,
    image: input.isolated ? image : 'none',
    seed: input.seed,
  };
}
