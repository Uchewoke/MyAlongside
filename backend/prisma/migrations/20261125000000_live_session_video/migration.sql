-- AlterTable
ALTER TABLE "LiveSession" ADD COLUMN     "videoProvider" TEXT,
ADD COLUMN     "videoRoomName" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "LiveSession_videoRoomName_key" ON "LiveSession"("videoRoomName");

