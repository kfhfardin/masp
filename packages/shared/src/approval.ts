import { z } from "zod"

export const ApprovalRequired = z.object({
  status: z.literal("approval_required"),
  error: z.literal("USER_APPROVAL_REQUIRED"),
  approval_id: z.string(),
  action: z.string(),
  expires_at: z.number().int(),
})
export type ApprovalRequired = z.infer<typeof ApprovalRequired>
export const ApprovalStatus = z.enum(["pending", "denied", "executed", "stale", "expired"])
export const ApprovalView = z.object({
  approval_id: z.string(), agent_id: z.string(), handle: z.string(), action: z.string(),
  subspace_id: z.string().nullable(), created_at: z.number().int(), expires_at: z.number().int(),
  status: ApprovalStatus, prompt: z.string().optional(), preview: z.record(z.unknown()).optional(), result: z.unknown().optional(),
})
export type ApprovalView = z.infer<typeof ApprovalView>
