-- AlterTable
ALTER TABLE "Conversation" ADD COLUMN     "callRoomExpiresAt" TIMESTAMP(3),
ADD COLUMN     "callRoomName" TEXT,
ADD COLUMN     "callRoomProvider" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Conversation_callRoomName_key" ON "Conversation"("callRoomName");

