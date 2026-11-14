import { ok } from "@/lib/http";
import { TEMPLATES } from "@/lib/templates";

export function GET() {
  return ok(Object.entries(TEMPLATES).map(([id, t]) => ({ id, label: t.label, schema: t.schema })));
}
