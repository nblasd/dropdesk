import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { zipSync } from "fflate";
import manifest from "../../../../extensions/aliexpress/manifest.json";

export const runtime = "nodejs";
export const dynamic = "force-static";

export async function GET() {
  const source = join(process.cwd(), "extensions", "aliexpress");
  const files = ["manifest.json", "background.mjs", "price-reader.mjs"];
  const contents = await Promise.all(files.map(async (file) => [file, await readFile(join(source, file))] as const));
  const archive = zipSync({ "dropdesk-aliexpress": Object.fromEntries(contents) });

  return new Response(new Uint8Array(archive), {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="dropdesk-aliexpress-${manifest.version}.zip"`,
    },
  });
}
