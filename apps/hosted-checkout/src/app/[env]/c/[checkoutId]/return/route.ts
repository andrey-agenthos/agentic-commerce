import { cookies } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';
import { storefront } from '../../../../../lib/api';
import { callerFor } from '../../../../../lib/page';
import {
  CallFailed,
  completeAndConfirm,
  continuePayment,
  paymentCookieName,
  type Call,
  type DeclineReason,
} from '../../../../../lib/payment';

// §8.5 `on GET /c/{id}/return`: the PSP brings the shopper back (GET, or POST for some forms).
// The query is only passed on: F16 asks the gateway for the result (the connector never trusts
// it). Approved → complete and confirm (§8.6); anything else → back to the page with a notice.

type Params = { params: Promise<{ env: string; checkoutId: string }> };

async function handle(request: NextRequest, { params }: Params): Promise<NextResponse> {
  const { env, checkoutId } = await params;
  const page = new URL(`/${env}/c/${encodeURIComponent(checkoutId)}`, request.nextUrl.origin);
  const back = (notice: 'failed' | 'pending', reason?: DeclineReason) => {
    page.searchParams.set('payment', notice);
    if (reason !== undefined && reason !== 'other') page.searchParams.set('reason', reason);
    return NextResponse.redirect(page, 303);
  };
  const caller = await callerFor(env, checkoutId);
  const jar = await cookies();
  const transactionId = jar.get(paymentCookieName(checkoutId))?.value;
  if (caller === null || transactionId === undefined) return back('failed');

  const data: Record<string, string> = Object.fromEntries(request.nextUrl.searchParams);
  if (request.method === 'POST') {
    const form = await request.formData().catch(() => null);
    form?.forEach((value, key) => {
      if (typeof value === 'string') data[key] = value;
    });
  }
  const call: Call = async (method, path, body) => {
    const result = await storefront<unknown>(caller, method, path, body);
    if (!result.ok) throw new CallFailed(result.errors[0]?.code ?? 'INTERNAL');
    return result.data as never;
  };
  try {
    const step = await continuePayment(call, { checkoutId, transactionId, data });
    if (step.kind === 'failed' && step.code === 'PAYMENT_PENDING') return back('pending');
    if (step.kind !== 'complete') {
      return back('failed', step.kind === 'failed' ? step.reason : undefined);
    }
    const next = await completeAndConfirm(call, {
      environment: env,
      checkoutId,
      transactionId,
    });
    jar.delete(paymentCookieName(checkoutId));
    return NextResponse.redirect(new URL(next, request.nextUrl.origin), 303);
  } catch (error) {
    // §8.5: the payment is accepted but not final yet; the waiting view takes over.
    if (error instanceof CallFailed && error.code === 'PAYMENT_PENDING') return back('pending');
    if (error instanceof CallFailed) return back('failed');
    throw error;
  }
}

export const GET = handle;
export const POST = handle;
