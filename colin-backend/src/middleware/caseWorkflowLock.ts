import type { RequestHandler } from 'express';
import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const localWriters = new Map<string, Promise<void>>();
const LEASE_MS = 120000;
type WorkflowLock = { _id: string; owner: string; expiresAt: Date };

/** Serialize read/modify/save workflows across requests and server instances.
 * Hold ownership until the handler finishes, including when its browser disconnects.
 * Existing workflow version checks remain the final protection against stale saves.
 */
export const withCaseWorkflowLock = (handler: RequestHandler): RequestHandler => async (req, res, next) => {
  const caseId = req.params.caseId;
  if (typeof caseId !== 'string' || !mongoose.isValidObjectId(caseId)) {
    res.status(400).json({ message: 'Invalid case ID.' });
    return;
  }
  const previous = localWriters.get(caseId) || Promise.resolve();
  let releaseLocal!: () => void;
  const waiting = new Promise<void>(resolve => { releaseLocal = resolve; });
  localWriters.set(caseId, waiting);
  await previous;
  const owner = randomUUID();
  let locks: mongoose.Collection<WorkflowLock> | undefined;
  let acquired = false;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  try {
    const collection = mongoose.connection.collection<WorkflowLock>('workflow_mutation_locks');
    locks = collection;
    const deadline = Date.now() + 60000;
    while (!acquired && Date.now() < deadline) {
      try {
        const lock = await collection.findOneAndUpdate(
          { _id: caseId, expiresAt: { $lte: new Date() } },
          { $set: { owner, expiresAt: new Date(Date.now() + LEASE_MS) } },
          { upsert: true, returnDocument: 'after' },
        );
        acquired = lock?.owner === owner;
      } catch (error: any) {
        if (error.code !== 11000) throw error;
      }
      if (!acquired) await delay(50 + Math.floor(Math.random() * 50));
    }
    if (!acquired) {
      res.status(503).json({ message: 'This matter is still saving another change. Please retry this action.' });
      return;
    }
    heartbeat = setInterval(() => {
      void collection.updateOne({ _id: caseId, owner }, { $set: { expiresAt: new Date(Date.now() + LEASE_MS) } })
        .catch(() => { /* The lease expires if the server loses its database connection. */ });
    }, LEASE_MS / 3);
    await handler(req, res, next);
  } catch (error) {
    next(error);
  } finally {
    if (heartbeat) clearInterval(heartbeat);
    if (acquired && locks) await locks.deleteOne({ _id: caseId, owner }).catch(() => {});
    releaseLocal();
    if (localWriters.get(caseId) === waiting) localWriters.delete(caseId);
  }
};
