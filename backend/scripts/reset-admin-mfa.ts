/**
 * Recovery tool: clears MFA enrollment for a user who is locked out of the
 * admin console (authenticator codes rejected, no backup codes saved).
 *
 * This does NOT touch email/password/role — only the three MFA fields. After
 * running it, the next admin login will show the normal "MFA enrollment
 * required" screen (see AdminLoginForm.tsx / admin-session.controller.ts),
 * generating a brand-new secret to scan, which sidesteps whatever stale or
 * out-of-sync secret/clock caused the old one to stop verifying.
 *
 * Also revokes any live admin console sessions for the account, since a step
 * this sensitive (dropping a security factor) should force a fresh login.
 *
 * Usage:
 *   npm run admin:reset-mfa -- <email>
 */
import dns from "dns";
import path from "path";
import dotenv from "dotenv";
import { PrismaClient } from "@prisma/client";

// This script is run directly with ts-node (not through the app's bootstrap),
// so DATABASE_URL isn't in the environment yet — load it from backend/.env,
// same as src/lib/prisma.ts does for the main app.
dotenv.config({ path: path.resolve(__dirname, "../.env") });

// See backend/src/lib/prisma.ts for why this is needed.
dns.setDefaultResultOrder("ipv4first");

const prisma = new PrismaClient();

async function main() {
  const [email] = process.argv.slice(2);

  if (!email) {
    console.error("Usage: npm run admin:reset-mfa -- <email>");
    process.exit(1);
  }

  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, email: true, role: true, mfaEnabled: true },
  });

  if (!user) {
    console.error(`No user found with email ${email}`);
    process.exit(1);
  }

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { mfaEnabled: false, mfaSecret: null, mfaBackupCodes: [] },
    });

    const revoked = await tx.adminSession.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    await tx.auditLog.create({
      data: {
        userId: user.id,
        action: "MFA_DISABLED",
        metadata: { reason: "manual-recovery-reset-script", revokedSessions: revoked.count },
      },
    });
  });

  console.log(`MFA cleared for ${user.email} (id: ${user.id}, role: ${user.role}).`);
  console.log("Any live admin sessions for this account were revoked.");
  console.log("Next login will prompt fresh MFA enrollment (new QR code).");
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
