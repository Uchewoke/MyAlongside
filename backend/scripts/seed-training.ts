/**
 * Seed/refresh training modules from src/services/credentialing/training-content.ts.
 * Idempotent: upserts by key. Content changes only take effect for mentors'
 * pass status when the module `version` is bumped.
 *
 *   npx ts-node scripts/seed-training.ts
 */

import path from "path";
import dotenv from "dotenv";
dotenv.config({ path: path.resolve(process.cwd(), ".env") });
dotenv.config({ path: path.resolve(process.cwd(), "../.env"), override: false });

import { TRAINING_MODULES } from "../src/services/credentialing/training-content";
import { DEFAULT_MONETIZATION_CONFIG } from "../src/config/monetization";
import { withRls, SYSTEM } from "../src/lib/rls";
import { prisma } from "../src/lib/prisma";

async function main() {
  const pass = DEFAULT_MONETIZATION_CONFIG.credentialing.quizPassPercent;
  await withRls(SYSTEM, async (tx) => {
    for (const [i, m] of TRAINING_MODULES.entries()) {
      const data = { title: m.title, tier: m.tier, lifeEventSlug: m.lifeEventSlug ?? null, sortOrder: i, lessons: m.lessons as any, quiz: m.quiz as any, passPercent: pass, version: m.version, active: true };
      await tx.trainingModule.upsert({ where: { key: m.key }, create: { key: m.key, ...data }, update: data });
    }
  });
  console.log(`Seeded ${TRAINING_MODULES.length} training modules.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
