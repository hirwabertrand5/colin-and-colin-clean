import mongoose, { Schema } from 'mongoose';
import { LOSS_CATEGORIES } from '../../config/clientFeedbackSchema';

// Separate collection keeps confidential notes out of prospect and public form payloads.
const lossReview = new Schema({
  prospectId: { type: Schema.Types.ObjectId, ref: 'Prospect', unique: true, required: true },
  category: { type: String, enum: LOSS_CATEGORIES, required: true },
  avoidable: { type: Boolean, required: true },
  probability: { type: Number, min: 0, max: 100, required: true },
  improvement: { type: String, required: true },
  submittedBy: String, decidedBy: String, decisionNote: String, decidedAt: Date,
  revision: { type: Number, default: 0 },
  history: [{ _id: false, actorId: Schema.Types.ObjectId, actor: String, action: String, at: Date, note: String }],
}, { timestamps: true });
export default mongoose.model('ProspectLossReview', lossReview);
