-- AlterTable
ALTER TABLE "AccountCredit" ADD COLUMN     "idempotencyKey" TEXT,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'GRANTED';

-- CreateIndex
CREATE UNIQUE INDEX "AccountCredit_idempotencyKey_key" ON "AccountCredit"("idempotencyKey");

