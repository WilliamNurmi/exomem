-- CreateEnum
CREATE TYPE "ContentModality" AS ENUM ('TEXT', 'AUDIO', 'IMAGE', 'VIDEO', 'LOCATION', 'MIXED');

-- CreateEnum
CREATE TYPE "PipelineStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "sources" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "category_key" TEXT NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_batches" (
    "id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "status" "PipelineStatus" NOT NULL,
    "import_label" TEXT,
    "input_path" TEXT NOT NULL,
    "input_checksum" TEXT,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "imported_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "import_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingestion_runs" (
    "id" UUID NOT NULL,
    "import_batch_id" UUID NOT NULL,
    "ingester_key" TEXT NOT NULL,
    "ingester_version" TEXT NOT NULL,
    "status" "PipelineStatus" NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "config" JSONB,
    "metrics" JSONB,
    "error_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ingestion_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "raw_items" (
    "id" UUID NOT NULL,
    "import_batch_id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "raw_type_key" TEXT NOT NULL,
    "source_path" TEXT NOT NULL,
    "external_id" TEXT,
    "source_timestamp" TIMESTAMP(3),
    "timezone_offset_minutes" INTEGER,
    "payload_json" JSONB,
    "text_payload" TEXT,
    "file_path" TEXT,
    "mime_type" TEXT,
    "file_size_bytes" INTEGER,
    "sha256" TEXT,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "raw_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "people" (
    "id" UUID NOT NULL,
    "display_name" TEXT,
    "is_primary_user" BOOLEAN NOT NULL DEFAULT false,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "people_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "person_identities" (
    "id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "external_id" TEXT,
    "username" TEXT,
    "display_name" TEXT,
    "profile_url" TEXT,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "person_identities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collections" (
    "id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "parent_collection_id" UUID,
    "collection_type_key" TEXT NOT NULL,
    "external_id" TEXT,
    "external_path" TEXT,
    "title" TEXT,
    "is_pending" BOOLEAN,
    "is_still_participant" BOOLEAN,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "collections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collection_members" (
    "id" UUID NOT NULL,
    "collection_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "person_identity_id" UUID,
    "role_key" TEXT NOT NULL,
    "joined_at" TIMESTAMP(3),
    "left_at" TIMESTAMP(3),
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "collection_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "records" (
    "id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "collection_id" UUID,
    "record_type_key" TEXT NOT NULL,
    "modality" "ContentModality" NOT NULL,
    "external_id" TEXT,
    "author_person_id" UUID,
    "author_identity_id" UUID,
    "occurred_at" TIMESTAMP(3),
    "metadata" JSONB,
    "current_version_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "record_participants" (
    "id" UUID NOT NULL,
    "record_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "person_identity_id" UUID,
    "role_key" TEXT NOT NULL,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "record_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "record_versions" (
    "id" UUID NOT NULL,
    "record_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "ingestion_run_id" UUID,
    "title" TEXT,
    "body_text" TEXT,
    "language_code" TEXT,
    "start_at" TIMESTAMP(3),
    "end_at" TIMESTAMP(3),
    "duration_ms" INTEGER,
    "local_timezone" TEXT,
    "local_utc_offset_minutes" INTEGER,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "record_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "record_version_raw_items" (
    "id" UUID NOT NULL,
    "record_version_id" UUID NOT NULL,
    "raw_item_id" UUID NOT NULL,
    "derivation_type_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "record_version_raw_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "record_relations" (
    "id" UUID NOT NULL,
    "from_record_id" UUID NOT NULL,
    "to_record_id" UUID NOT NULL,
    "relation_type_key" TEXT NOT NULL,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "record_relations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_assets" (
    "id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "external_id" TEXT,
    "modality" "ContentModality" NOT NULL,
    "mime_type" TEXT,
    "storage_path" TEXT NOT NULL,
    "sha256" TEXT,
    "file_size_bytes" INTEGER,
    "duration_ms" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "media_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "record_version_assets" (
    "id" UUID NOT NULL,
    "record_version_id" UUID NOT NULL,
    "media_asset_id" UUID NOT NULL,
    "role_key" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "record_version_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "record_locations" (
    "id" UUID NOT NULL,
    "record_version_id" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "horizontal_accuracy_meters" DOUBLE PRECISION,
    "vertical_accuracy_meters" DOUBLE PRECISION,
    "speed_meters_per_second" DOUBLE PRECISION,
    "altitude_meters" DOUBLE PRECISION,
    "captured_at" TIMESTAMP(3),
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "record_locations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "text_chunks" (
    "id" UUID NOT NULL,
    "record_version_id" UUID NOT NULL,
    "chunk_index" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "token_count" INTEGER,
    "char_start" INTEGER,
    "char_end" INTEGER,
    "start_ms" INTEGER,
    "end_ms" INTEGER,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "text_chunks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chunk_embeddings" (
    "id" UUID NOT NULL,
    "text_chunk_id" UUID NOT NULL,
    "model_key" TEXT NOT NULL,
    "dimensions" INTEGER NOT NULL,
    "embedding" halfvec NOT NULL,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chunk_embeddings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sources_key_key" ON "sources"("key");

-- CreateIndex
CREATE INDEX "sources_category_key_idx" ON "sources"("category_key");

-- CreateIndex
CREATE INDEX "import_batches_source_id_idx" ON "import_batches"("source_id");

-- CreateIndex
CREATE INDEX "import_batches_status_idx" ON "import_batches"("status");

-- CreateIndex
CREATE INDEX "import_batches_imported_at_idx" ON "import_batches"("imported_at");

-- CreateIndex
CREATE INDEX "ingestion_runs_import_batch_id_idx" ON "ingestion_runs"("import_batch_id");

-- CreateIndex
CREATE INDEX "ingestion_runs_status_idx" ON "ingestion_runs"("status");

-- CreateIndex
CREATE INDEX "ingestion_runs_started_at_idx" ON "ingestion_runs"("started_at");

-- CreateIndex
CREATE INDEX "raw_items_source_id_idx" ON "raw_items"("source_id");

-- CreateIndex
CREATE INDEX "raw_items_external_id_idx" ON "raw_items"("external_id");

-- CreateIndex
CREATE INDEX "raw_items_source_timestamp_idx" ON "raw_items"("source_timestamp");

-- CreateIndex
CREATE INDEX "raw_items_raw_type_key_idx" ON "raw_items"("raw_type_key");

-- CreateIndex
CREATE UNIQUE INDEX "raw_items_import_batch_id_source_path_key" ON "raw_items"("import_batch_id", "source_path");

-- CreateIndex
CREATE INDEX "people_display_name_idx" ON "people"("display_name");

-- CreateIndex
CREATE INDEX "person_identities_source_id_username_idx" ON "person_identities"("source_id", "username");

-- CreateIndex
CREATE INDEX "person_identities_person_id_idx" ON "person_identities"("person_id");

-- CreateIndex
CREATE UNIQUE INDEX "person_identities_source_id_external_id_key" ON "person_identities"("source_id", "external_id");

-- CreateIndex
CREATE INDEX "collections_source_id_collection_type_key_idx" ON "collections"("source_id", "collection_type_key");

-- CreateIndex
CREATE INDEX "collections_parent_collection_id_idx" ON "collections"("parent_collection_id");

-- CreateIndex
CREATE INDEX "collections_source_id_external_id_idx" ON "collections"("source_id", "external_id");

-- CreateIndex
CREATE INDEX "collection_members_person_id_role_key_idx" ON "collection_members"("person_id", "role_key");

-- CreateIndex
CREATE UNIQUE INDEX "collection_members_collection_id_person_id_role_key_key" ON "collection_members"("collection_id", "person_id", "role_key");

-- CreateIndex
CREATE UNIQUE INDEX "records_current_version_id_key" ON "records"("current_version_id");

-- CreateIndex
CREATE INDEX "records_occurred_at_idx" ON "records"("occurred_at");

-- CreateIndex
CREATE INDEX "records_source_id_occurred_at_idx" ON "records"("source_id", "occurred_at");

-- CreateIndex
CREATE INDEX "records_collection_id_occurred_at_idx" ON "records"("collection_id", "occurred_at");

-- CreateIndex
CREATE INDEX "records_record_type_key_idx" ON "records"("record_type_key");

-- CreateIndex
CREATE INDEX "records_author_person_id_occurred_at_idx" ON "records"("author_person_id", "occurred_at");

-- CreateIndex
CREATE INDEX "records_modality_idx" ON "records"("modality");

-- CreateIndex
CREATE INDEX "record_participants_person_id_role_key_idx" ON "record_participants"("person_id", "role_key");

-- CreateIndex
CREATE INDEX "record_participants_person_identity_id_idx" ON "record_participants"("person_identity_id");

-- CreateIndex
CREATE UNIQUE INDEX "record_participants_record_id_person_id_role_key_key" ON "record_participants"("record_id", "person_id", "role_key");

-- CreateIndex
CREATE INDEX "record_versions_ingestion_run_id_idx" ON "record_versions"("ingestion_run_id");

-- CreateIndex
CREATE INDEX "record_versions_start_at_idx" ON "record_versions"("start_at");

-- CreateIndex
CREATE INDEX "record_versions_end_at_idx" ON "record_versions"("end_at");

-- CreateIndex
CREATE UNIQUE INDEX "record_versions_record_id_version_key" ON "record_versions"("record_id", "version");

-- CreateIndex
CREATE INDEX "record_version_raw_items_raw_item_id_idx" ON "record_version_raw_items"("raw_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "record_version_raw_items_record_version_id_raw_item_id_key" ON "record_version_raw_items"("record_version_id", "raw_item_id");

-- CreateIndex
CREATE INDEX "record_relations_to_record_id_idx" ON "record_relations"("to_record_id");

-- CreateIndex
CREATE INDEX "record_relations_relation_type_key_idx" ON "record_relations"("relation_type_key");

-- CreateIndex
CREATE UNIQUE INDEX "record_relations_from_record_id_to_record_id_relation_type__key" ON "record_relations"("from_record_id", "to_record_id", "relation_type_key");

-- CreateIndex
CREATE INDEX "media_assets_sha256_idx" ON "media_assets"("sha256");

-- CreateIndex
CREATE INDEX "media_assets_modality_idx" ON "media_assets"("modality");

-- CreateIndex
CREATE INDEX "media_assets_mime_type_idx" ON "media_assets"("mime_type");

-- CreateIndex
CREATE UNIQUE INDEX "media_assets_source_id_storage_path_key" ON "media_assets"("source_id", "storage_path");

-- CreateIndex
CREATE INDEX "record_version_assets_media_asset_id_idx" ON "record_version_assets"("media_asset_id");

-- CreateIndex
CREATE INDEX "record_version_assets_role_key_idx" ON "record_version_assets"("role_key");

-- CreateIndex
CREATE UNIQUE INDEX "record_version_assets_record_version_id_media_asset_id_role_key" ON "record_version_assets"("record_version_id", "media_asset_id", "role_key");

-- CreateIndex
CREATE INDEX "record_locations_captured_at_idx" ON "record_locations"("captured_at");

-- CreateIndex
CREATE INDEX "record_locations_latitude_longitude_idx" ON "record_locations"("latitude", "longitude");

-- CreateIndex
CREATE UNIQUE INDEX "record_locations_record_version_id_sequence_key" ON "record_locations"("record_version_id", "sequence");

-- CreateIndex
CREATE INDEX "text_chunks_record_version_id_idx" ON "text_chunks"("record_version_id");

-- CreateIndex
CREATE INDEX "text_chunks_token_count_idx" ON "text_chunks"("token_count");

-- CreateIndex
CREATE UNIQUE INDEX "text_chunks_record_version_id_chunk_index_key" ON "text_chunks"("record_version_id", "chunk_index");

-- CreateIndex
CREATE INDEX "chunk_embeddings_model_key_dimensions_idx" ON "chunk_embeddings"("model_key", "dimensions");

-- CreateIndex
CREATE UNIQUE INDEX "chunk_embeddings_text_chunk_id_model_key_key" ON "chunk_embeddings"("text_chunk_id", "model_key");

-- AddForeignKey
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_runs" ADD CONSTRAINT "ingestion_runs_import_batch_id_fkey" FOREIGN KEY ("import_batch_id") REFERENCES "import_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "raw_items" ADD CONSTRAINT "raw_items_import_batch_id_fkey" FOREIGN KEY ("import_batch_id") REFERENCES "import_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "raw_items" ADD CONSTRAINT "raw_items_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "person_identities" ADD CONSTRAINT "person_identities_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "person_identities" ADD CONSTRAINT "person_identities_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collections" ADD CONSTRAINT "collections_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collections" ADD CONSTRAINT "collections_parent_collection_id_fkey" FOREIGN KEY ("parent_collection_id") REFERENCES "collections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collection_members" ADD CONSTRAINT "collection_members_collection_id_fkey" FOREIGN KEY ("collection_id") REFERENCES "collections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collection_members" ADD CONSTRAINT "collection_members_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collection_members" ADD CONSTRAINT "collection_members_person_identity_id_fkey" FOREIGN KEY ("person_identity_id") REFERENCES "person_identities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "records" ADD CONSTRAINT "records_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "records" ADD CONSTRAINT "records_collection_id_fkey" FOREIGN KEY ("collection_id") REFERENCES "collections"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "records" ADD CONSTRAINT "records_author_person_id_fkey" FOREIGN KEY ("author_person_id") REFERENCES "people"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "records" ADD CONSTRAINT "records_author_identity_id_fkey" FOREIGN KEY ("author_identity_id") REFERENCES "person_identities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "records" ADD CONSTRAINT "records_current_version_id_fkey" FOREIGN KEY ("current_version_id") REFERENCES "record_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_participants" ADD CONSTRAINT "record_participants_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_participants" ADD CONSTRAINT "record_participants_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_participants" ADD CONSTRAINT "record_participants_person_identity_id_fkey" FOREIGN KEY ("person_identity_id") REFERENCES "person_identities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_versions" ADD CONSTRAINT "record_versions_record_id_fkey" FOREIGN KEY ("record_id") REFERENCES "records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_versions" ADD CONSTRAINT "record_versions_ingestion_run_id_fkey" FOREIGN KEY ("ingestion_run_id") REFERENCES "ingestion_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_version_raw_items" ADD CONSTRAINT "record_version_raw_items_record_version_id_fkey" FOREIGN KEY ("record_version_id") REFERENCES "record_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_version_raw_items" ADD CONSTRAINT "record_version_raw_items_raw_item_id_fkey" FOREIGN KEY ("raw_item_id") REFERENCES "raw_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_relations" ADD CONSTRAINT "record_relations_from_record_id_fkey" FOREIGN KEY ("from_record_id") REFERENCES "records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_relations" ADD CONSTRAINT "record_relations_to_record_id_fkey" FOREIGN KEY ("to_record_id") REFERENCES "records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "sources"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_version_assets" ADD CONSTRAINT "record_version_assets_record_version_id_fkey" FOREIGN KEY ("record_version_id") REFERENCES "record_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_version_assets" ADD CONSTRAINT "record_version_assets_media_asset_id_fkey" FOREIGN KEY ("media_asset_id") REFERENCES "media_assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "record_locations" ADD CONSTRAINT "record_locations_record_version_id_fkey" FOREIGN KEY ("record_version_id") REFERENCES "record_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "text_chunks" ADD CONSTRAINT "text_chunks_record_version_id_fkey" FOREIGN KEY ("record_version_id") REFERENCES "record_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chunk_embeddings" ADD CONSTRAINT "chunk_embeddings_text_chunk_id_fkey" FOREIGN KEY ("text_chunk_id") REFERENCES "text_chunks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

