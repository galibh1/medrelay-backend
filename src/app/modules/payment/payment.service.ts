import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../errors/AppError.js";
import type { Prisma, Payment } from "../../../generated/prisma/client.js";

function config() {
  const key = process.env.STRIPE_SECRET_KEY;
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  const url = process.env.SERVER_URL?.replace(/\/$/, "");
  if (
    !key ||
    !/^rk_test_[a-zA-Z0-9]+$/.test(key) ||
    !secret?.startsWith("whsec_") ||
    !url ||
    !/^https:\/\/[\w.-]+$|^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(url) ||
    process.env.STRIPE_CURRENCY !== "usd"
  )
    throw new AppError(503, "Sandbox payments unavailable");
  const frontend = process.env.PAYMENT_RETURN_ORIGIN?.replace(/\/$/, "");
  if (frontend && !/^https:\/\/[\w.-]+$|^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(frontend))
    throw new AppError(503, "Invalid checkout return origin");
  return {
    stripe: new Stripe(key, { timeout: 10000, maxNetworkRetries: 1 }),
    secret,
    base: frontend ? frontend + "/payment" : url + "/api/v1/payments",
  };
}
async function lock(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM invoices WHERE id=${id}::uuid FOR UPDATE`;
}
function check(s: Stripe.Checkout.Session, p: Payment) {
  if (
    s.livemode !== false ||
    s.mode !== "payment" ||
    s.metadata?.app !== "medrelay" ||
    s.metadata.paymentId !== p.id ||
    s.metadata.invoiceId !== p.invoiceId ||
    s.client_reference_id !== p.id ||
    s.amount_total !== p.amountMinor ||
    s.currency !== p.currency.toLowerCase() ||
    (p.checkoutSessionId && p.checkoutSessionId !== s.id)
  )
    throw new AppError(409, "Checkout mismatch");
}
async function external<T>(operation: () => Promise<T>) {
  try {
    return await operation();
  } catch {
    throw new AppError(503, "Stripe unavailable. Retry shortly.");
  }
}
export async function checkout(invoiceId: string, userId: string) {
  const { stripe, base } = config();
  const p = await prisma.$transaction(async (tx) => {
    await lock(tx, invoiceId);
    const i = await tx.invoice.findFirst({
      where: {
        id: invoiceId,
        trip: { status: "COMPLETED", dispatch: { emergency: { patientId: userId } } },
      },
    });
    if (!i) throw new AppError(404, "Invoice not found");
    if (i.status !== "UNPAID" || i.amountMinor < 50 || i.currency !== "USD")
      throw new AppError(409, "Invoice is not payable");
    const existing = await tx.payment.findFirst({
      where: { invoiceId, status: { in: ["PENDING", "PROCESSING", "PAID", "REFUNDED"] } },
    });
    if (existing) {
      // Never replay an unbound request past Stripe's idempotency retention window.
      if (
        existing.status !== "PENDING" ||
        (!existing.checkoutSessionId && Date.now() - existing.createdAt.getTime() > 23 * 3600000)
      )
        throw new AppError(409, "Payment requires reconciliation");
      return existing;
    }
    return tx.payment.create({
      data: {
        invoiceId,
        amountMinor: i.amountMinor,
        currency: i.currency,
        idempotencyKey: randomUUID(),
      },
    });
  });
  const id = p.checkoutSessionId;
  const s = await external(() =>
    id
      ? stripe.checkout.sessions.retrieve(id)
      : stripe.checkout.sessions.create(
          {
            mode: "payment",
            allowed_payment_method_types: ["card"],
            client_reference_id: p.id,
            metadata: { app: "medrelay", paymentId: p.id, invoiceId: p.invoiceId },
            line_items: [
              {
                quantity: 1,
                price_data: {
                  currency: "usd",
                  unit_amount: p.amountMinor,
                  product_data: { name: "MedRelay service" },
                },
              },
            ],
            success_url: base + "/success",
            cancel_url: base + "/cancel",
          },
          { idempotencyKey: p.idempotencyKey },
        ),
  );
  check(s, p);
  const bound = await prisma.payment.updateMany({
    where: {
      id: p.id,
      status: "PENDING",
      OR: [{ checkoutSessionId: null }, { checkoutSessionId: s.id }],
    },
    data: { checkoutSessionId: s.id, expiresAt: new Date(s.expires_at * 1000) },
  });
  if (bound.count && s.status === "expired" && s.payment_status === "unpaid") {
    await prisma.payment.updateMany({
      where: { id: p.id, status: "PENDING", checkoutSessionId: s.id },
      data: { status: "EXPIRED" },
    });
    throw new AppError(409, "Session expired. Retry checkout.");
  }
  if (!bound.count || s.status !== "open" || !s.url)
    throw new AppError(409, "Checkout closed. Check payment status.");
  return {
    paymentId: p.id,
    invoiceId: p.invoiceId,
    checkoutUrl: s.url,
    amountMinor: p.amountMinor,
    currency: p.currency,
  };
}
const events = [
  "checkout.session.completed",
  "checkout.session.expired",
  "checkout.session.async_payment_succeeded",
  "checkout.session.async_payment_failed",
];
export async function receive(body: Buffer, signature?: string) {
  if (!signature || !Buffer.isBuffer(body)) throw new AppError(400, "Invalid webhook signature");
  const { stripe, secret } = config();
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, signature, secret);
  } catch {
    throw new AppError(400, "Invalid webhook signature");
  }
  if (event.livemode !== false || !events.includes(event.type)) return;
  const input = event.data.object as Stripe.Checkout.Session;
  if (input.metadata?.app !== "medrelay" || !z.uuid().safeParse(input.metadata.paymentId).success)
    return;
  const paymentId = input.metadata.paymentId!;
  const p = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!p) return;
  check(input, p);
  if (await prisma.stripeWebhookEvent.findUnique({ where: { eventId: event.id } })) return;
  const s = await external(() => stripe.checkout.sessions.retrieve(input.id));
  check(s, p);
  if (s.id !== input.id) throw new AppError(409, "Session mismatch");
  const intent = typeof s.payment_intent === "string" ? s.payment_intent : s.payment_intent?.id;
  const paid = s.status === "complete" && s.payment_status === "paid";
  const failed =
    !paid &&
    s.status === "complete" &&
    event.type === "checkout.session.async_payment_failed" &&
    intent &&
    (await external(() => stripe.paymentIntents.retrieve(intent))).status === "canceled";
  if (paid && !intent) throw new AppError(503, "Missing payment reference");
  await prisma.$transaction(async (tx) => {
    await lock(tx, p.invoiceId);
    if (await tx.stripeWebhookEvent.findUnique({ where: { eventId: event.id } })) return;
    const current = await tx.payment.findUniqueOrThrow({
      where: { id: p.id },
      include: { invoice: true },
    });
    check(s, current);
    const i = current.invoice;
    if (
      i.amountMinor !== p.amountMinor ||
      i.currency !== p.currency ||
      current.checkoutSessionId !== s.id
    )
      throw new AppError(503, "Payment awaiting reconciliation");
    if (i.status === "UNPAID" && ["PENDING", "PROCESSING"].includes(current.status)) {
      const status = paid
        ? "PAID"
        : failed
          ? "FAILED"
          : s.status === "expired"
            ? "EXPIRED"
            : s.status === "complete"
              ? "PROCESSING"
              : current.status;
      await tx.payment.update({
        where: { id: p.id },
        data: { status, paymentIntentId: intent ?? current.paymentIntentId },
      });
      if (paid) {
        await tx.invoice.update({
          where: { id: i.id },
          data: { status: "PAID", paidAt: new Date() },
        });
        await tx.auditLog.create({
          data: { action: "PAYMENT_VERIFIED", entityType: "Payment", entityId: p.id },
        });
      }
    }
    await tx.stripeWebhookEvent.create({
      data: { eventId: event.id, eventType: event.type, paymentId: p.id, processedAt: new Date() },
    });
  });
}
