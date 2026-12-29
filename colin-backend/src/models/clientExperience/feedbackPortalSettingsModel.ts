import mongoose, { Schema } from 'mongoose';

const schema = new Schema({
  key: { type: String, unique: true, default: 'feedback' },
  notificationEmail: { type: String, default: 'hirwabertrand10@gmail.com' },
  defaultExpiryDays: { type: Number, default: 14 },
  lowRatingThreshold: { type: Number, default: 2 },
  quarterly: { type: Boolean, default: true },
  reminders: { type: Boolean, default: true },
  milestoneRules: [{ _id: false, templateId: String, key: String, scope: String, trigger: String, from: Date }],
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true });
export default mongoose.model('FeedbackPortalSettings', schema);
