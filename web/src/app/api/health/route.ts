import { OPENAI_MODEL } from "@/lib/config";
import { ok, route } from "@/lib/http";
import { ingestHealth } from "@/lib/ingest";
import { queueStats } from "@/lib/queue";

export const dynamic = "force-dynamic";

export const GET = route(async () =>
  ok({
    openai: { configured: Boolean(process.env.OPENAI_API_KEY), model: OPENAI_MODEL },
    ingest: await ingestHealth(),
    queue: queueStats(),
  }),
);
