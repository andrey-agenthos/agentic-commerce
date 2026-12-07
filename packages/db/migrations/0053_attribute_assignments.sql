CREATE TABLE "product_attribute_value" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"attribute_id" uuid NOT NULL,
	"attribute_value_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "product_attribute_value_product_id_attribute_id_attribute_value_id_pk" PRIMARY KEY("product_id","attribute_id","attribute_value_id"),
	CONSTRAINT "product_attribute_value_sort_order" CHECK ("product_attribute_value"."sort_order" BETWEEN 0 AND 99)
);
--> statement-breakpoint
ALTER TABLE "product_attribute_value" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "variant_attribute_value" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"attribute_id" uuid NOT NULL,
	"attribute_value_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "variant_attribute_value_variant_id_attribute_id_attribute_value_id_pk" PRIMARY KEY("variant_id","attribute_id","attribute_value_id"),
	CONSTRAINT "variant_attribute_value_sort_order" CHECK ("variant_attribute_value"."sort_order" BETWEEN 0 AND 99)
);
--> statement-breakpoint
ALTER TABLE "variant_attribute_value" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "product_attribute_value" ADD CONSTRAINT "product_attribute_value_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_attribute_value" ADD CONSTRAINT "product_attribute_value_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_attribute_value" ADD CONSTRAINT "product_attribute_value_attribute_id_attribute_id_fk" FOREIGN KEY ("attribute_id") REFERENCES "public"."attribute"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_attribute_value" ADD CONSTRAINT "product_attribute_value_attribute_value_id_attribute_value_id_fk" FOREIGN KEY ("attribute_value_id") REFERENCES "public"."attribute_value"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_attribute_value" ADD CONSTRAINT "variant_attribute_value_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_attribute_value" ADD CONSTRAINT "variant_attribute_value_variant_id_product_variant_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."product_variant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_attribute_value" ADD CONSTRAINT "variant_attribute_value_product_id_product_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."product"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_attribute_value" ADD CONSTRAINT "variant_attribute_value_attribute_id_attribute_id_fk" FOREIGN KEY ("attribute_id") REFERENCES "public"."attribute"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "variant_attribute_value" ADD CONSTRAINT "variant_attribute_value_attribute_value_id_attribute_value_id_fk" FOREIGN KEY ("attribute_value_id") REFERENCES "public"."attribute_value"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_product_attribute_value_value" ON "product_attribute_value" USING btree ("environment_id","attribute_value_id","product_id");--> statement-breakpoint
CREATE INDEX "ix_product_attribute_value_attribute" ON "product_attribute_value" USING btree ("environment_id","attribute_id","product_id");--> statement-breakpoint
CREATE INDEX "ix_variant_attribute_value_value" ON "variant_attribute_value" USING btree ("environment_id","attribute_value_id","variant_id");--> statement-breakpoint
CREATE INDEX "ix_variant_attribute_value_product" ON "variant_attribute_value" USING btree ("environment_id","product_id","attribute_id");--> statement-breakpoint
CREATE INDEX "ix_variant_attribute_value_attribute" ON "variant_attribute_value" USING btree ("environment_id","attribute_id","variant_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "product_attribute_value" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "variant_attribute_value" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
-- F06 §5.10, §5.11 invariants, checked at commit: the value belongs to the attribute, an owned value
-- belongs to this owner, and single-valued input types hold one row per owner and attribute (BR-F06-31).
CREATE FUNCTION "attribute_assignment_invariants"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_input_type text;
  v_value_attribute uuid;
  v_owner_product uuid;
  v_owner_variant uuid;
  v_count integer;
BEGIN
  SELECT input_type INTO v_input_type FROM public.attribute WHERE id = NEW.attribute_id;
  SELECT attribute_id, owner_product_id, owner_variant_id
    INTO v_value_attribute, v_owner_product, v_owner_variant
    FROM public.attribute_value WHERE id = NEW.attribute_value_id;
  IF v_value_attribute IS NULL THEN
    RETURN NULL; -- the value was deleted in the same transaction; the cascade removes this row
  END IF;
  IF v_value_attribute <> NEW.attribute_id THEN
    RAISE EXCEPTION 'value % does not belong to attribute %', NEW.attribute_value_id, NEW.attribute_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'attribute_assignment_value_attribute';
  END IF;
  IF TG_TABLE_NAME = 'product_attribute_value' THEN
    IF v_owner_variant IS NOT NULL OR (v_owner_product IS NOT NULL AND v_owner_product <> NEW.product_id) THEN
      RAISE EXCEPTION 'owned value % belongs to another owner', NEW.attribute_value_id
        USING ERRCODE = 'check_violation', CONSTRAINT = 'attribute_assignment_owned_value';
    END IF;
    IF v_input_type NOT IN ('multiselect', 'multi_reference') THEN
      SELECT count(*) INTO v_count FROM public.product_attribute_value
        WHERE product_id = NEW.product_id AND attribute_id = NEW.attribute_id;
    END IF;
  ELSE
    IF v_owner_product IS NOT NULL OR (v_owner_variant IS NOT NULL AND v_owner_variant <> NEW.variant_id) THEN
      RAISE EXCEPTION 'owned value % belongs to another owner', NEW.attribute_value_id
        USING ERRCODE = 'check_violation', CONSTRAINT = 'attribute_assignment_owned_value';
    END IF;
    IF v_input_type NOT IN ('multiselect', 'multi_reference') THEN
      SELECT count(*) INTO v_count FROM public.variant_attribute_value
        WHERE variant_id = NEW.variant_id AND attribute_id = NEW.attribute_id;
    END IF;
  END IF;
  IF v_count > 1 THEN
    RAISE EXCEPTION 'attribute % is single-valued', NEW.attribute_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'attribute_assignment_single_valued';
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "attribute_assignment_invariants" AFTER INSERT OR UPDATE ON "product_attribute_value"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "attribute_assignment_invariants"();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "attribute_assignment_invariants" AFTER INSERT OR UPDATE ON "variant_attribute_value"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "attribute_assignment_invariants"();

-- F06.7: schema change lock
CREATE TABLE "schema_change_lock" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"scope_kind" text NOT NULL,
	"scope_id" uuid NOT NULL,
	"bulk_operation_id" text NOT NULL,
	"operation" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "schema_change_lock_scope_kind_scope_id_pk" PRIMARY KEY("scope_kind","scope_id")
);
--> statement-breakpoint
ALTER TABLE "schema_change_lock" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "schema_change_lock" ADD CONSTRAINT "schema_change_lock_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_schema_change_lock_operation" ON "schema_change_lock" USING btree ("environment_id","bulk_operation_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "schema_change_lock" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));