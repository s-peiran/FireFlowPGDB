import { NextRequest, NextResponse } from "next/server";
import pool from "../../../../lib/db/pool";
import { withApiAuth } from "../../../../lib/api-auth";

function getTodayBounds(): [Date, Date] {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return [start, end];
}

function getMonthBounds(): [Date, Date] {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return [start, end];
}

type RouteContext = { params: Promise<{ slug?: string[] }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const { slug = [] } = await context.params;
  const route = slug.join("/");

  return withApiAuth(request, async ({ userId }) => {
    if (route === "" || route === "day-expense") {
      try {
        const [start, end] = getTodayBounds();
        const { rows } = await pool.query(
          `SELECT COALESCE(SUM(amount), 0) as total FROM "transaction"
           WHERE user_id = $1 AND type = 'expense' AND "dateTime" >= $2 AND "dateTime" < $3`,
          [userId, start, end],
        );
        return NextResponse.json(Number(rows[0].total) || 0, { status: 200 });
      } catch (error) {
        console.error("Error fetching daily expenses:", error);
        return NextResponse.json(
          { error: "Failed to fetch daily expenses" },
          { status: 500 },
        );
      }
    }

    if (route === "month-expense") {
      try {
        const [start, end] = getMonthBounds();
        const { rows } = await pool.query(
          `SELECT COALESCE(SUM(amount), 0) as total FROM "transaction"
           WHERE user_id = $1 AND type = 'expense' AND "dateTime" >= $2 AND "dateTime" < $3`,
          [userId, start, end],
        );
        return NextResponse.json(Number(rows[0].total) || 0, { status: 200 });
      } catch (error) {
        console.error("Error fetching monthly expenses:", error);
        return NextResponse.json(
          { error: "Failed to fetch monthly expenses" },
          { status: 500 },
        );
      }
    }

    if (route === "month-income") {
      try {
        const [start, end] = getMonthBounds();
        const { rows } = await pool.query(
          `SELECT COALESCE(SUM(amount), 0) as total FROM "transaction"
           WHERE user_id = $1 AND type = 'income' AND "dateTime" >= $2 AND "dateTime" < $3`,
          [userId, start, end],
        );
        return NextResponse.json(Number(rows[0].total) || 0, { status: 200 });
      } catch (error) {
        console.error("Error fetching monthly income:", error);
        return NextResponse.json(
          { error: "Failed to fetch monthly income" },
          { status: 500 },
        );
      }
    }

    return NextResponse.json({ error: "Not found" }, { status: 404 });
  });
}

export async function POST(request: NextRequest, context: RouteContext) {
  const { slug = [] } = await context.params;
  const route = slug.join("/");

  return withApiAuth(request, async ({ userId }) => {
    if (
      route === "filtered-month-expense" ||
      route === "filter-month-expense"
    ) {
      const body = await request.json().catch(() => ({}));
      try {
        const [start, end] = getMonthBounds();
        const { rows } = await pool.query(
          `SELECT COALESCE(SUM(amount), 0) as total FROM "transaction"
           WHERE user_id = $1 AND type = 'expense' AND category = $2 AND "dateTime" >= $3 AND "dateTime" < $4`,
          [userId, body.category, start, end],
        );
        return NextResponse.json(Number(rows[0].total) || 0, { status: 200 });
      } catch (error) {
        console.error("Error fetching filtered monthly expenses:", error);
        return NextResponse.json(
          { error: "Failed to fetch filtered monthly expenses" },
          { status: 500 },
        );
      }
    }

    return NextResponse.json({ error: "Not found" }, { status: 404 });
  });
}
