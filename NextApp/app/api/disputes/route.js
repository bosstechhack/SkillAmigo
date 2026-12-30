// app/api/disputes/route.js

import pool from '../db';
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from '../../lib/auth';
import { PLATFORM_ACCOUNT_ID } from '../../lib/platform';

const PLATFORM_FEE = 0.02;

// Admin list of all disputes, open ones first.
export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (session.user.role !== 'admin') {
      return NextResponse.json({ error: 'Admins only' }, { status: 403 });
    }

    const { rows } = await pool.query(
      `SELECT d.dispute_id, d.booking_id, d.reason, d.resolution, d.status, d.created_at,
              r.name AS raised_by_name, r.email AS raised_by_email,
              buyer.name AS buyer_name, seller.name AS seller_name,
              g.title AS gig_title, b.coins_paid
       FROM disputes d
       JOIN bookings b ON b.booking_id = d.booking_id
       JOIN gigs g ON g.gig_id = b.gig_id
       JOIN users r ON r.user_id = d.raised_by
       JOIN users buyer ON buyer.user_id = b.buyer_id
       JOIN users seller ON seller.user_id = b.seller_id
       ORDER BY (d.status = 'open') DESC, d.created_at DESC`
    );
    return NextResponse.json({ disputes: rows });
  } catch (error) {
    console.error('Error fetching disputes:', error);
    return NextResponse.json({ error: 'Failed to fetch disputes' }, { status: 500 });
  }
}

// Buyer or seller raises a dispute on a paid (confirmed) booking.
// The coins stay held until an admin resolves it with PATCH below.
export async function POST(req) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const raised_by = session.user.id;
  const { booking_id, reason } = await req.json();

  if (!booking_id || !reason) {
    return NextResponse.json({ error: 'Missing booking_id or reason' }, { status: 400 });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const bookingRes = await client.query(
      `SELECT status FROM bookings
       WHERE booking_id = $1 AND (buyer_id = $2 OR seller_id = $2)
       FOR UPDATE`,
      [booking_id, raised_by]
    );
    if (bookingRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Unauthorized to dispute this booking' }, { status: 403 });
    }

    // Only a confirmed booking has coins held, so only it can be disputed.
    // This also blocks a second dispute, since the status becomes 'disputed'.
    if (bookingRes.rows[0].status !== 'confirmed') {
      await client.query('ROLLBACK');
      return NextResponse.json(
        { error: 'Only confirmed bookings can be disputed' },
        { status: 400 }
      );
    }

    const disputeRes = await client.query(
      `INSERT INTO disputes (booking_id, raised_by, reason)
       VALUES ($1, $2, $3)
       RETURNING *`,
      [booking_id, raised_by, reason]
    );

    await client.query(
      `UPDATE bookings SET status = 'disputed', updated_at = NOW() WHERE booking_id = $1`,
      [booking_id]
    );

    await client.query('COMMIT');
    return NextResponse.json(disputeRes.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error submitting dispute:', error);
    return NextResponse.json({ error: 'Failed to submit dispute' }, { status: 500 });
  } finally {
    client.release();
  }
}

// Admin resolves an open dispute and releases the held coins.
// Body: { dispute_id, decision: 'refund_buyer' | 'pay_seller', resolution?: string }
//  - refund_buyer: buyer gets the full amount back, booking becomes 'cancelled', dispute 'resolved'
//  - pay_seller:   seller gets 98%, platform 2%, booking becomes 'completed', dispute 'rejected'
export async function PATCH(req) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (session.user.role !== 'admin') {
    return NextResponse.json({ error: 'Admins only' }, { status: 403 });
  }

  const { dispute_id, decision, resolution } = await req.json();

  if (!dispute_id || !['refund_buyer', 'pay_seller'].includes(decision)) {
    return NextResponse.json(
      { error: "dispute_id and decision ('refund_buyer' or 'pay_seller') are required" },
      { status: 400 }
    );
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const disputeRes = await client.query(
      `SELECT booking_id, status FROM disputes WHERE dispute_id = $1 FOR UPDATE`,
      [dispute_id]
    );
    if (disputeRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Dispute not found' }, { status: 404 });
    }
    if (disputeRes.rows[0].status !== 'open') {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Dispute is already closed' }, { status: 400 });
    }

    const bookingRes = await client.query(
      `SELECT buyer_id, seller_id, coins_paid, status FROM bookings
       WHERE booking_id = $1 FOR UPDATE`,
      [disputeRes.rows[0].booking_id]
    );
    const booking = bookingRes.rows[0];
    if (!booking || booking.status !== 'disputed') {
      await client.query('ROLLBACK');
      return NextResponse.json({ error: 'Booking is not in disputed state' }, { status: 400 });
    }

    const amount = Number(booking.coins_paid);

    if (decision === 'refund_buyer') {
      await client.query(
        `UPDATE users SET balance = balance + $1 WHERE user_id = $2`,
        [amount, booking.buyer_id]
      );
      await client.query(
        `INSERT INTO transactions (user_id, seller_id, type, amount)
         VALUES ($1, $2, 'refund', $3)`,
        [booking.buyer_id, booking.seller_id, amount]
      );
      await client.query(
        `UPDATE bookings SET status = 'cancelled', updated_at = NOW() WHERE booking_id = $1`,
        [disputeRes.rows[0].booking_id]
      );
    } else {
      const fee = Math.round(amount * PLATFORM_FEE * 100) / 100;
      const sellerAmount = amount - fee;

      await client.query(
        `UPDATE users SET balance = balance + $1 WHERE user_id = $2`,
        [sellerAmount, booking.seller_id]
      );
      await client.query(
        `INSERT INTO transactions (user_id, seller_id, type, amount)
         VALUES ($1, $2, 'earning', $3)`,
        [booking.buyer_id, booking.seller_id, sellerAmount]
      );
      if (fee > 0) {
        await client.query(
          `UPDATE users SET balance = balance + $1 WHERE user_id = $2`,
          [fee, PLATFORM_ACCOUNT_ID]
        );
        await client.query(
          `INSERT INTO transactions (user_id, seller_id, type, amount)
           VALUES ($1, NULL, 'commission', $2)`,
          [PLATFORM_ACCOUNT_ID, fee]
        );
      }
      await client.query(
        `UPDATE bookings SET status = 'completed', updated_at = NOW() WHERE booking_id = $1`,
        [disputeRes.rows[0].booking_id]
      );
    }

    const updated = await client.query(
      `UPDATE disputes SET status = $1, resolution = $2
       WHERE dispute_id = $3 RETURNING *`,
      [
        decision === 'refund_buyer' ? 'resolved' : 'rejected',
        resolution || (decision === 'refund_buyer' ? 'Refunded to buyer' : 'Paid to seller'),
        dispute_id,
      ]
    );

    await client.query('COMMIT');
    return NextResponse.json(updated.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error resolving dispute:', error);
    return NextResponse.json({ error: 'Failed to resolve dispute' }, { status: 500 });
  } finally {
    client.release();
  }
}
