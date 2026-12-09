import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { transform } from 'esbuild';
const source = await readFile(new URL('../src/utils/caseManagementProjection.ts', import.meta.url), 'utf8');
const compiled = await transform(source, { loader: 'ts', format: 'esm', target: 'es2022' });
const { projectCaseManagement } = await import(`data:text/javascript;base64,${Buffer.from(compiled.code).toString('base64')}`);
const at = '2026-12-09T10:00:00.000Z';
const earlier = '2026-12-08T10:00:00.000Z';
const base = { caseId: 'case-a', workflowVersion: 4, myRole: 'initiator', canEnterQualityScore: false, qualityScore: null,
  earnedFees: { staffEarnedTotal: 1234 }, steps: [
    { stepKey: 'a', status: 'Done', doneAt: earlier, correctionRequest: { reason: 'Fix text', requestedAt: earlier, requestedBy: 'Reviewer' } },
    { stepKey: 'b', status: 'Done', doneAt: earlier },
  ] };
const original = structuredClone(base);
const pending = [{ kind: 'review', stepKey: 'a', at }, { kind: 'review', stepKey: 'b', at }];
const projected = projectCaseManagement(base, pending);
assert.deepEqual(projected.steps.map(step => step.status), ['Awaiting Review', 'Awaiting Review']);
assert.equal(projected.steps[0].doneAt, earlier);
assert.equal(projected.steps[0].correctionRequest.resolvedAt, at);
assert.equal(projected.earnedFees, base.earnedFees, 'Provisional work never invents earnings');
assert.equal(projected.workflowVersion, 4, 'Only the backend advances the confirmed version');
assert.deepEqual(base, original, 'The last confirmed snapshot stays untouched');
assert.deepEqual(projectCaseManagement(base, pending.slice(1)).steps.map(step => step.status), ['Done', 'Awaiting Review'],
  'Rolling back one failed action keeps unrelated provisional work');
const acknowledged = { ...base, workflowVersion: 6, steps: projected.steps.map(step => ({ ...step, submittedAt: earlier })) };
assert.equal(projectCaseManagement(acknowledged, pending).steps[0].submittedAt, earlier, 'Acknowledged timestamps win over provisional timestamps');
for (const qualityScore of [null, 0, 90]) {
  const review = { ...base, qualityScore, steps: [{ stepKey: 'a', status: 'Awaiting Review', doneAt: earlier, submittedAt: earlier }] };
  const next = projectCaseManagement(review, [{ kind: 'approval', stepKey: 'a', at }]).steps[0];
  assert.equal(next.status, qualityScore === null ? 'Awaiting Approval' : 'Completed');
  assert.equal(next.approvedAt, undefined, 'Review never invents final approval');
  if (qualityScore !== null) assert.equal(next.completionBasis, 'review');
}
const reviewed = { ...base, steps: [{ stepKey: 'a', status: 'Completed', completionBasis: 'review', doneAt: earlier, completedAt: earlier }] };
const signed = projectCaseManagement(reviewed, [{ kind: 'approve', stepKey: 'a', at }]).steps[0];
assert.equal(signed.approvedAt, at);
assert.equal(signed.completedAt, earlier, 'Optional sign-off retains the original completion');
assert.equal(signed.completionBasis, 'review');
assert.equal(projectCaseManagement(base, [{ kind: 'approve', stepKey: 'a', at }]).steps[0], base.steps[0], 'The display cannot skip a required review');
assert.equal(projectCaseManagement(base, []), base, 'Clearing the pending list restores the authoritative state');
console.log('PASS: immediate status projection, per-action rollback, confirmed timestamps, unchanged earnings/versions, quality-zero completion and optional sign-off');
