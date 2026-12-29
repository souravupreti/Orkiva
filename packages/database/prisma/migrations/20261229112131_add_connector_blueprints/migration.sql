-- CreateTable
CREATE TABLE "ConnectorBlueprint" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "category" TEXT NOT NULL DEFAULT 'action',
    "authType" TEXT NOT NULL DEFAULT 'none',
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "inputFields" JSONB NOT NULL DEFAULT '[]',
    "requestTemplate" JSONB NOT NULL,
    "responseTransform" TEXT NOT NULL DEFAULT 'json',
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConnectorBlueprint_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ConnectorBlueprint_slug_key" ON "ConnectorBlueprint"("slug");

-- CreateIndex
CREATE INDEX "ConnectorBlueprint_isActive_category_idx" ON "ConnectorBlueprint"("isActive", "category");
