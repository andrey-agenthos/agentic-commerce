CREATE TABLE "page_attribute_value" (
	"environment_id" uuid DEFAULT current_setting('app.environment_id')::uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"attribute_id" uuid NOT NULL,
	"attribute_value_id" uuid NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "page_attribute_value_page_id_attribute_id_attribute_value_id_pk" PRIMARY KEY("page_id","attribute_id","attribute_value_id"),
	CONSTRAINT "page_attribute_value_sort_order" CHECK ("page_attribute_value"."sort_order" BETWEEN 0 AND 99)
);
--> statement-breakpoint
ALTER TABLE "page_attribute_value" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "page_attribute_value" ADD CONSTRAINT "page_attribute_value_environment_id_environment_id_fk" FOREIGN KEY ("environment_id") REFERENCES "public"."environment"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_attribute_value" ADD CONSTRAINT "page_attribute_value_page_id_page_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."page"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_attribute_value" ADD CONSTRAINT "page_attribute_value_attribute_id_attribute_id_fk" FOREIGN KEY ("attribute_id") REFERENCES "public"."attribute"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_attribute_value" ADD CONSTRAINT "page_attribute_value_attribute_value_id_attribute_value_id_fk" FOREIGN KEY ("attribute_value_id") REFERENCES "public"."attribute_value"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ix_page_attribute_value_value" ON "page_attribute_value" USING btree ("environment_id","attribute_value_id","page_id");--> statement-breakpoint
CREATE INDEX "ix_page_attribute_value_attribute" ON "page_attribute_value" USING btree ("environment_id","attribute_id","page_id");--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "page_attribute_value" AS PERMISSIVE FOR ALL TO public USING (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid)) WITH CHECK (environment_id = (SELECT nullif(current_setting('app.environment_id', true), '')::uuid));--> statement-breakpoint
-- F06 §5.10–5.12 invariants, now for pages as well: the value belongs to the attribute, an owned value
-- belongs to this owner, and single-valued input types hold one row per owner and attribute (BR-F06-31).
CREATE OR REPLACE FUNCTION "attribute_assignment_invariants"() RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_input_type text;
  v_value_attribute uuid;
  v_owner_product uuid;
  v_owner_variant uuid;
  v_owner_page uuid;
  v_product uuid;
  v_variant uuid;
  v_page uuid;
  v_count integer;
BEGIN
  SELECT input_type INTO v_input_type FROM public.attribute WHERE id = NEW.attribute_id;
  SELECT attribute_id, owner_product_id, owner_variant_id, owner_page_id
    INTO v_value_attribute, v_owner_product, v_owner_variant, v_owner_page
    FROM public.attribute_value WHERE id = NEW.attribute_value_id;
  IF v_value_attribute IS NULL THEN
    RETURN NULL; -- the value was deleted in the same transaction; the cascade removes this row
  END IF;
  IF v_value_attribute <> NEW.attribute_id THEN
    RAISE EXCEPTION 'value % does not belong to attribute %', NEW.attribute_value_id, NEW.attribute_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'attribute_assignment_value_attribute';
  END IF;
  -- The owner of this row; the other two stay NULL.
  IF TG_TABLE_NAME = 'product_attribute_value' THEN
    v_product := NEW.product_id;
  ELSIF TG_TABLE_NAME = 'variant_attribute_value' THEN
    v_variant := NEW.variant_id;
  ELSE
    v_page := NEW.page_id;
  END IF;
  IF (v_owner_product IS NOT NULL AND v_owner_product IS DISTINCT FROM v_product)
    OR (v_owner_variant IS NOT NULL AND v_owner_variant IS DISTINCT FROM v_variant)
    OR (v_owner_page IS NOT NULL AND v_owner_page IS DISTINCT FROM v_page) THEN
    RAISE EXCEPTION 'owned value % belongs to another owner', NEW.attribute_value_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'attribute_assignment_owned_value';
  END IF;
  IF v_input_type NOT IN ('multiselect', 'multi_reference') THEN
    IF v_product IS NOT NULL THEN
      SELECT count(*) INTO v_count FROM public.product_attribute_value
        WHERE product_id = v_product AND attribute_id = NEW.attribute_id;
    ELSIF v_variant IS NOT NULL THEN
      SELECT count(*) INTO v_count FROM public.variant_attribute_value
        WHERE variant_id = v_variant AND attribute_id = NEW.attribute_id;
    ELSE
      SELECT count(*) INTO v_count FROM public.page_attribute_value
        WHERE page_id = v_page AND attribute_id = NEW.attribute_id;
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
CREATE CONSTRAINT TRIGGER "attribute_assignment_invariants" AFTER INSERT OR UPDATE ON "page_attribute_value"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION "attribute_assignment_invariants"();
