// A single workflow save can reuse inputs just read by its authorized handler.
// Weak keys keep this private to the document/request; sessions always reread
// inside their transaction, and a second save never reuses the old snapshot.
type ActivityRateContext = { matter: any; users: any[]; stored: any[]; previous: any };
const contexts = new WeakMap<object, ActivityRateContext>();

export const primeActivityRateCapture = (doc: any, context: ActivityRateContext) => {
  if (doc && !doc.isNew && !doc.$session() &&
      String(doc._id) === String(context.previous?._id) &&
      String(doc.caseId) === String(context.matter?._id) && doc.__v === context.previous?.__v) {
    contexts.set(doc, context);
  }
};

export const consumeActivityRateContext = (doc: any) => {
  const context = contexts.get(doc);
  contexts.delete(doc);
  return context && !doc.$session() && !doc.isNew && doc.__v === context.previous?.__v &&
    String(doc._id) === String(context.previous?._id) && String(doc.caseId) === String(context.matter?._id) ? context : undefined;
};
