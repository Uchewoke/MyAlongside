-- AlterTable
ALTER TABLE "LiveSession" ADD COLUMN     "reminder1hSentTo" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "reminder24hSentTo" TEXT[] DEFAULT ARRAY[]::TEXT[];
