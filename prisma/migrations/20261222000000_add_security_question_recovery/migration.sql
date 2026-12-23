ALTER TABLE "users"
  ADD COLUMN "recoveryQuestion" TEXT,
  ADD COLUMN "recoveryAnswerHash" TEXT,
  ADD COLUMN "recoveryFailedAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "recoveryLockedUntil" TIMESTAMP(3);
