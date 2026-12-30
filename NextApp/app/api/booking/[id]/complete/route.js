// app/api/bookings/[id]/complete/route.js
import pool from "../../../db";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "../../../../lib/auth";
import { PLATFORM_ACCOUNT_ID } from "../../../../lib/platform";

export async function PATCH(req, context) {
     const params  = await context.params;  // await the context to get params
     const bookingId = params.id;

  try {
    const session = await getServerSession(authOptions);
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const sellerId = session.user.id;

    // All balance and status changes happen in one transaction
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      // Fetch and lock the booking so a double click cannot pay out twice
      const bookingRes = await client.query(
        `SELECT buyer_id, seller_id, coins_paid, status 
         FROM bookings WHERE booking_id = $1
         FOR UPDATE`,
        [bookingId]
      );

      if (bookingRes.rowCount === 0) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Booking not found" }, { status: 404 });
      }

      const { buyer_id, seller_id, coins_paid, status } = bookingRes.rows[0];

      if (seller_id!== sellerId) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Unauthorized to complete booking" }, { status: 403 });
      }

      if (status !== "confirmed") {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: "Booking is not in confirmed state" }, { status: 400 });
      }

      // Calculate admin fee (2%)
      const adminFee = coins_paid * 0.02;
      const sellerAmount = coins_paid - adminFee;

      // Transfer funds to seller
      await client.query(
        `UPDATE users SET balance = balance + $1 WHERE user_id = $2`,
        [sellerAmount, seller_id]
      );
      //transfer to admin
      await client.query(
        `UPDATE users SET balance = balance + $1 WHERE user_id = $2`,
        [adminFee, PLATFORM_ACCOUNT_ID]
      );

      // Log seller credit transaction
      await client.query(
        `INSERT INTO transactions (user_id, seller_id, type, amount)
         VALUES ($1, $2, 'earning', $3)`,
        [buyer_id, seller_id, sellerAmount]
      );

      // Optionally, log admin commission
      await client.query(
        `INSERT INTO transactions (user_id, seller_id, type, amount)
         VALUES ($1, NULL, 'commission', $2)`,
        [PLATFORM_ACCOUNT_ID, adminFee]
      );

      // Update booking status
      await client.query(
        `UPDATE bookings SET status = 'completed', updated_at = NOW() WHERE booking_id = $1`,
        [bookingId]
      );

      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }

    return NextResponse.json(
      { success: true, message: "Booking completed and payment transferred" },
      { status: 200 }
    );
  } catch (error) {
    console.error("Booking completion error:", error);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
