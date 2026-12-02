import { labPriceCommand } from "@/lib/lab-price-command";
import { requireSession } from "@/lib/session";
export const dynamic = "force-dynamic";
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return labPriceCommand(await requireSession(), request, (await params).id);
}
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return labPriceCommand(await requireSession(), request, (await params).id);
}
