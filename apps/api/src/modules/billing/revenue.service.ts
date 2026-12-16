import { Injectable } from '@nestjs/common';
import {
  addDaysToDate,
  indiaDate,
  indiaDayStart,
  type RevenueReport,
  type revenueQuerySchema,
} from '@adsapp/shared';
import type { z } from 'zod';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { csvText } from './csv-cell';

type Query = z.output<typeof revenueQuerySchema>;

interface Row {
  key: string;
  label: string;
  payments: bigint;
  gross: bigint;
  gst: bigint;
  refunded: bigint;
}

/**
 * Revenue reports (A-08): paid payments by day, month, plan, district or state (from the shop's pincode), in India
 * time, with GST and refunds; CSV for export. A payment counts on the day it
 * was paid; refunds are shown against the payment they refund.
 */
@Injectable()
export class RevenueService {
  constructor(private readonly prisma: PrismaService) {}

  async report(q: Query): Promise<RevenueReport> {
    const today = indiaDate();
    const from = q.from ?? `${today.slice(0, 8)}01`;
    const to = q.to ?? today;
    const start = indiaDayStart(from);
    const end = indiaDayStart(addDaysToDate(to, 1));

    const group = {
      day: Prisma.sql`to_char((p.paid_at AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD')`,
      month: Prisma.sql`to_char(p.paid_at AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM')`,
      plan: Prisma.sql`CASE WHEN p.purpose = 'subscription' THEN COALESCE(pl.code::text, 'plan') ELSE p.purpose::text END`,
      district: Prisma.sql`COALESCE(pc.district || ', ' || pc.state, 'none')`,
      state: Prisma.sql`COALESCE(pc.state, 'none')`,
    }[q.groupBy];
    const label = {
      day: group,
      month: group,
      plan: Prisma.sql`CASE WHEN p.purpose = 'subscription' THEN COALESCE(pk.name, pl.name, 'Plan') WHEN p.purpose = 'whatsapp_recharge' THEN 'WhatsApp credits' WHEN p.purpose = 'event' THEN 'Event posts' ELSE 'Banner slots' END`,
      district: Prisma.sql`COALESCE(pc.district || ', ' || pc.state, 'No pincode')`,
      state: Prisma.sql`COALESCE(pc.state, 'No pincode')`,
    }[q.groupBy];

    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT ${group} AS key, ${label} AS label,
             COUNT(*) AS payments, COALESCE(SUM(p.amount), 0) AS gross,
             COALESCE(SUM(p.gst_amount), 0) AS gst, COALESCE(SUM(p.refunded_amount), 0) AS refunded
      FROM payments p
      JOIN shops s ON s.id = p.shop_id
      LEFT JOIN pincodes pc ON pc.pincode = s.pincode
      LEFT JOIN subscriptions sub ON sub.id = p.subscription_id
      LEFT JOIN plans pl ON pl.id = sub.plan_id
      LEFT JOIN packages pk ON pk.id = sub.package_id
      WHERE p.status IN ('paid', 'refunded', 'partially_refunded')
        AND p.paid_at >= ${start} AND p.paid_at < ${end}
      GROUP BY 1, 2
      ORDER BY 1`;

    const out = rows.map((r) => {
      const gross = Number(r.gross);
      const refunded = Number(r.refunded);
      return {
        key: r.key,
        label: r.label,
        payments: Number(r.payments),
        gross,
        gst: Number(r.gst),
        refunded,
        net: gross - refunded,
      };
    });
    const sum = (k: 'payments' | 'gross' | 'gst' | 'refunded' | 'net') =>
      out.reduce((total, r) => total + r[k], 0);
    return {
      groupBy: q.groupBy,
      from,
      to,
      rows: out,
      totals: {
        payments: sum('payments'),
        gross: sum('gross'),
        gst: sum('gst'),
        refunded: sum('refunded'),
        net: sum('net'),
      },
    };
  }

  /** The report as CSV, amounts in rupees. */
  csv(report: RevenueReport): string {
    const rupees = (paise: number) => (paise / 100).toFixed(2);
    // Text cells (group key, label) go through csvText: labels are admin-made
    // plan names and district/state names (CSV injection). Amounts stay numbers.
    const line = (cells: (string | number)[]) => cells.join(',');
    return [
      line([
        csvText(report.groupBy),
        'label',
        'payments',
        'gross_inr',
        'gst_inr',
        'refunded_inr',
        'net_inr',
      ]),
      ...report.rows.map((r) =>
        line([
          csvText(r.key),
          csvText(r.label),
          r.payments,
          rupees(r.gross),
          rupees(r.gst),
          rupees(r.refunded),
          rupees(r.net),
        ]),
      ),
      line([
        'total',
        '',
        report.totals.payments,
        rupees(report.totals.gross),
        rupees(report.totals.gst),
        rupees(report.totals.refunded),
        rupees(report.totals.net),
      ]),
    ].join('\n');
  }
}
