import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { BackgroundPlanReview } from "../../shared/background-plan-review";

interface BackgroundPlanOwner { kind: "development"; id: string }
interface PendingReview { owner: BackgroundPlanOwner; review: BackgroundPlanReview; activate: () => void; expiresAt: number }

export const backgroundPlanDecision = z.object({ id: z.uuid(), approved: z.boolean() }).strict();

const sameOwner = (a: BackgroundPlanOwner, b: BackgroundPlanOwner) => a.kind === b.kind && a.id === b.id;

/** Drafts are owned by the host. Only a trusted renderer's decision can activate the captured operation. */
class BackgroundPlanReviews {
  private pending = new Map<string, PendingReview>();

  propose(owner: BackgroundPlanOwner, details: Omit<BackgroundPlanReview, "id">, activate: () => void) {
    const review = { ...details, id: randomUUID() };
    this.pending.set(review.id, { owner, review, activate, expiresAt: Date.now() + 24 * 60 * 60_000 });
    this.list(owner);
    return review.id;
  }

  list(owner: BackgroundPlanOwner) {
    const now = Date.now();
    const reviews: BackgroundPlanReview[] = [];
    for (const [id, item] of this.pending) {
      if (item.expiresAt <= now) this.pending.delete(id);
      else if (sameOwner(item.owner, owner)) reviews.push(item.review);
    }
    return reviews;
  }

  decide(owner: BackgroundPlanOwner, { id, approved }: z.infer<typeof backgroundPlanDecision>) {
    const item = this.pending.get(id);
    if (!item || item.expiresAt <= Date.now() || !sameOwner(item.owner, owner)) throw new Error("这项待确认计划已失效，请重新发起。");
    this.pending.delete(id);
    if (approved) item.activate();
  }

}

export const backgroundPlanReviews = new BackgroundPlanReviews();
