import "server-only";
import type { CountLine } from "@/lib/monthly-counts";
import { fetchAll } from "@/lib/supabase/fetch-all";
import { createClient } from "@/lib/supabase/server";

/**
 * The lines of the orders invoiced between two Pacific dates, read with the signed-in user's
 * own client: public.filter_count_lines gives CDS every shop and a shop only its own orders.
 */
export async function loadCountLines(from: string, to: string): Promise<CountLine[]> {
  const supabase = await createClient();
  return fetchAll<CountLine>((a, b) => supabase.rpc("filter_count_lines", { p_from: from, p_to: to }).order("line_id").range(a, b));
}
