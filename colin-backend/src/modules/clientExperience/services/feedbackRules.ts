import Template from '../../../models/workflowTemplateModel';
import { MILESTONES } from '../../../config/clientFeedbackSchema';
import type { AuthRequest } from '../../../middleware/authMiddleware';
import { canConfigureFeedback, FeedbackError } from './feedbackPortalService';

const templates = () => Template.find({ active: true }).select('name version stages.key stages.title steps.key steps.title').sort({ name: 1 }).lean();
export async function templateChoices(req: AuthRequest) {
  if (!canConfigureFeedback(req)) throw new FeedbackError(403, 'Only coordinators can configure milestones.');
  return templates();
}
export async function validateRules(input: any, current: any[]) {
  if (input === undefined) return current;
  if (!Array.isArray(input) || input.length > 500) throw new FeedbackError(400, 'Invalid milestone rules.');
  const choices = input.length ? await templates() : [];
  const used = new Set<string>();
  return input.map(rule => {
    const { scope, key, templateId, trigger } = rule || {};
    const template = choices.find(t => String(t._id) === templateId);
    const targets = scope === 'stage' ? template?.stages : scope === 'step' ? template?.steps : [];
    const identity = [templateId, scope, key].join(':');
    const prior = current.find(r => r.scope === scope && r.key === key && r.templateId === templateId && r.trigger === trigger);
    if (used.has(identity) || !MILESTONES.includes(trigger) || (!prior && !targets?.some(t => t.key === key))) {
      throw new FeedbackError(400, 'Select one milestone for each stage or Key Action in an active workflow.');
    }
    used.add(identity);
    return { scope, key, templateId, trigger, from: prior?.from || new Date() };
  });
}
