

// app/api/bookings/route.js
import pool from '../db';
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from '../auth/[...nextauth]/route';

export async function POST(req) {
  try {
    const { gigId, scheduledDate, user_id } = await req.json();
    const dateToUse = scheduledDate || new Date().toISOString();

    // Who is booking: a signed-in user books for themselves. Without a session,
    // only the AI backend may call this route, using the shared internal key.
    const session = await getServerSession(authOptions);
    let buyerId;
    if (session?.user?.id) {
      buyerId = session.user.id;
    } else {
      const internalKey = req.headers.get("x-internal-key");
      if (!process.env.INTERNAL_API_KEY || internalKey !== process.env.INTERNAL_API_KEY) {
        return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
      }
      buyerId = user_id;
    }

    // Validate input
    if (!gigId || !buyerId) {
      return NextResponse.json({ message: "gigId and user_id are required" }, { status: 400 });
    }

    // Fetch seller and price from the gig, never from the request body
    const gigRes = await pool.query(
      `SELECT seller_id, COALESCE(avg_price, min_price) AS price FROM gigs WHERE gig_id = $1`,
      [gigId]
    );
    if (gigRes.rowCount === 0) {
      return NextResponse.json({ message: "Gig not found" }, { status: 404 });
    }
    const sellerId = gigRes.rows[0].seller_id;
    const coin = Number(gigRes.rows[0].price);

    if (sellerId === buyerId) {
      return NextResponse.json({ message: "You cannot book your own gig" }, { status: 400 });
    }

    // Check user balance
    const userBalanceRes = await pool.query(
      `SELECT balance FROM users WHERE user_id = $1`,
      [buyerId]
    );
    if (userBalanceRes.rowCount === 0) {
      return NextResponse.json({ message: "User not found" }, { status: 404 });
    }
    if (Number(userBalanceRes.rows[0].balance) < coin) {
      return NextResponse.json({ message: "Insufficient balance" }, { status: 400 });
    }

    // Prevent duplicate active booking
    const duplicateBooking = await pool.query(
      `SELECT booking_id FROM bookings 
       WHERE buyer_id = $1 AND gig_id = $2 AND status IN ('pending','confirmed')`,
      [buyerId, gigId]
    );
    if (duplicateBooking.rowCount > 0) {
      return NextResponse.json(
        { message: "You already have an active booking for this gig" },
        { status: 400 }
      );
    }

    // Insert booking
    await pool.query(
      `INSERT INTO bookings (buyer_id, gig_id, seller_id, scheduled_date, coins_paid, status)
       VALUES ($1, $2, $3, $4, $5, 'pending')`,
      [buyerId, gigId, sellerId, dateToUse, coin]
    );

    return NextResponse.json(
      { success: true, message: "Booking created" },
      { status: 201 }
    );
  } catch (error) {
    console.error("Booking creation error:", error);
    return NextResponse.json(
      { message: "Internal Server Error" },
      { status: 500 }
    );
  }
}
// hhh

