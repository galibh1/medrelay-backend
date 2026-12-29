CREATE TABLE "auth_rate_buckets" (
    "key" CHAR(64) NOT NULL,
    "hits" INTEGER NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "auth_rate_buckets_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "auth_rate_buckets_expiresAt_idx" ON "auth_rate_buckets"("expiresAt");
