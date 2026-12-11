import pool from "../db";
import { NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { authOptions } from "../auth/[...nextauth]/route";

export async function POST(req) {
  const session = await getServerSession(authOptions);
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const user_id = session.user.id;
  const { gig_id, booking_id, rating, review_text, image } = await req.json();

  const ratingNum = Number(rating);
  if (!gig_id || !booking_id || !Number.isInteger(ratingNum) || ratingNum < 1 || ratingNum > 5) {
    return NextResponse.json(
      { error: "gig_id, booking_id and a rating from 1 to 5 are required" },
      { status: 400 }
    );
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Only the buyer of a completed booking for this gig may review it.
    // Locking the booking stops two parallel requests both passing the checks.
    const bookingRes = await client.query(
      `SELECT booking_id FROM bookings
       WHERE booking_id = $1 AND gig_id = $2 AND buyer_id = $3 AND status = 'completed'
       FOR UPDATE`,
      [booking_id, gig_id, user_id]
    );
    if (bookingRes.rowCount === 0) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "You can only review a gig after a completed booking" },
        { status: 403 }
      );
    }

    // One review per completed booking: a buyer who completed this gig N times
    // can leave at most N reviews on it
    const countRes = await client.query(
      `SELECT
         (SELECT COUNT(*) FROM reviews  WHERE user_id = $1 AND gig_id = $2) AS reviews,
         (SELECT COUNT(*) FROM bookings WHERE buyer_id = $1 AND gig_id = $2 AND status = 'completed') AS completed`,
      [user_id, gig_id]
    );
    const { reviews, completed } = countRes.rows[0];
    if (Number(reviews) >= Number(completed)) {
      await client.query("ROLLBACK");
      return NextResponse.json(
        { error: "You have already reviewed this booking" },
        { status: 400 }
      );
    }

    const result = await client.query(
      `INSERT INTO reviews (user_id, gig_id, rating, review_text, image)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [user_id, gig_id, ratingNum, review_text || null, image || null]
    );

    await client.query("COMMIT");
    return NextResponse.json({
      message: "Review submitted successfully",
      review: result.rows[0],
    });
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Error submitting review:", error);
    return NextResponse.json(
      { error: "Failed to submit review" },
      { status: 500 }
    );
  } finally {
    client.release();
  }
}
