import { NextRequest, NextResponse } from "next/server";
import pool from "../../../../lib/db/pool";
import { withApiAuth } from "../../../../lib/api-auth";
import {
  getSessionCookieName,
  getSessionCookieOptions,
} from "../../../../lib/server-session";

function sanitizeUser(row: Record<string, unknown>) {
  const monthlySavings = Number(
    row.monthlySavings ?? row.monthly_savings ?? 0,
  );
  const monthlyResetDate = Number(
    row.monthlyResetDate ?? row.monthly_reset_date ?? 1,
  );
  return {
    user_id: row.user_id,
    username: row.username,
    email: row.email,
    name: row.name,
    monthlySavings,
    monthly_savings: monthlySavings,
    monthlyResetDate,
    monthly_reset_date: monthlyResetDate,
  };
}

const ALLOWED_USER_COLUMNS: Record<string, string> = {
  username: "username",
  name: "name",
  monthlySavings: '"monthlySavings"',
  monthly_savings: '"monthlySavings"',
  monthlyResetDate: '"monthlyResetDate"',
  monthly_reset_date: '"monthlyResetDate"',
};

type RouteContext = { params: Promise<{ slug?: string[] }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const { slug = [] } = await context.params;
  const route = slug.join("/");

  return withApiAuth(request, async ({ userId }) => {
    if (route === "") {
      try {
        const { rows } = await pool.query(
          'SELECT user_id, username, email, name, "monthlySavings", "monthlyResetDate" FROM "user" WHERE user_id = $1',
          [userId],
        );
        const user = rows[0];
        if (!user) {
          return NextResponse.json({ error: "User not found" }, { status: 404 });
        }
        return NextResponse.json(sanitizeUser(user), { status: 200 });
      } catch (error) {
        console.error("PG fetch error:", error);
        return NextResponse.json(
          { error: "Failed to fetch user" },
          { status: 500 },
        );
      }
    }

    if (route === "savings") {
      try {
        const { rows: userRows } = await pool.query(
          'SELECT user_id FROM "user" WHERE user_id = $1',
          [userId],
        );
        if (!userRows[0]) {
          return NextResponse.json({ error: "User not found" }, { status: 404 });
        }

        const { rows: allocations } = await pool.query(
          "SELECT allocated_amount FROM goal_participant WHERE user_id = $1",
          [userId],
        );

        const totalAllocated =
          allocations?.reduce(
            (sum: number, allocation: { allocated_amount?: number }) =>
              sum + Number(allocation.allocated_amount || 0),
            0,
          ) || 0;

        const today = new Date();
        const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
        const startOfLastMonth = new Date(
          today.getFullYear(),
          today.getMonth() - 1,
          1,
        );

        const { rows: transactionsBeforeMonth } = await pool.query(
          'SELECT amount, type, "dateTime" FROM "transaction" WHERE user_id = $1 AND "dateTime" < $2',
          [userId, firstOfMonth],
        );

        const { rows: transactionsLastMonth } = await pool.query(
          'SELECT amount, type, "dateTime" FROM "transaction" WHERE user_id = $1 AND "dateTime" >= $2 AND "dateTime" < $3',
          [userId, startOfLastMonth, firstOfMonth],
        );

        let totalIncome = 0;
        let totalExpenses = 0;
        transactionsBeforeMonth?.forEach((tx) => {
          if (tx.type === "income") totalIncome += Number(tx.amount || 0);
          else if (tx.type === "expense") totalExpenses += Number(tx.amount || 0);
        });

        let totalIncomeLastMonth = 0;
        let totalExpensesLastMonth = 0;
        transactionsLastMonth?.forEach((tx) => {
          if (tx.type === "income")
            totalIncomeLastMonth += Number(tx.amount || 0);
          else if (tx.type === "expense")
            totalExpensesLastMonth += Number(tx.amount || 0);
        });

        const baseSavings = totalIncome - totalExpenses;
        const baseSavingsLastMonth =
          totalIncomeLastMonth - totalExpensesLastMonth;
        const availableSavings = Math.max(0, baseSavings - totalAllocated);
        const availableSavingsLastMonth = Math.min(
          baseSavingsLastMonth,
          availableSavings,
        );

        return NextResponse.json(
          {
            availableSavings,
            availableSavingsLastMonth,
            totalAllocated,
            baseSavings,
          },
          { status: 200 },
        );
      } catch (error) {
        console.error("Error calculating user savings:", error);
        return NextResponse.json(
          { error: "Failed to calculate savings" },
          { status: 500 },
        );
      }
    }

    return NextResponse.json({ error: "Not found" }, { status: 404 });
  });
}

async function handleUpdateUser(userId: string, request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  try {
    const updates: string[] = [];
    const values: unknown[] = [];
    const seenCols = new Set<string>();
    let i = 1;

    for (const [key, value] of Object.entries(body ?? {})) {
      const col = ALLOWED_USER_COLUMNS[key];
      if (!col || seenCols.has(col)) continue;
      seenCols.add(col);
      updates.push(`${col} = $${i}`);
      values.push(value);
      i++;
    }

    if (updates.length === 0) {
      return NextResponse.json(
        { error: "No valid fields provided for update" },
        { status: 400 },
      );
    }

    values.push(userId);
    const query = `UPDATE "user" SET ${updates.join(", ")} WHERE user_id = $${i} RETURNING user_id, username, email, name, "monthlySavings", "monthlyResetDate"`;
    const { rows } = await pool.query(query, values);
    const user = rows[0];

    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    return NextResponse.json(sanitizeUser(user), { status: 200 });
  } catch (error) {
    console.error("PG update error:", error);
    return NextResponse.json(
      { error: "Failed to update user" },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest, context: RouteContext) {
  const { slug = [] } = await context.params;
  const route = slug.join("/");

  return withApiAuth(request, async ({ userId }) => {
    if (route === "filter") {
      const body = await request.json().catch(() => ({}));
      try {
        const { rows: users } = await pool.query(
          'SELECT username, name FROM "user" WHERE username ILIKE $1 AND user_id != $2',
          [`%${body.username || ""}%`, userId],
        );
        return NextResponse.json(users, { status: 200 });
      } catch (error) {
        console.error("PG filter error:", error);
        return NextResponse.json(
          { error: "Failed to fetch filtered users" },
          { status: 500 },
        );
      }
    }

    if (route === "update") {
      return handleUpdateUser(userId, request);
    }

    return NextResponse.json({ error: "Not found" }, { status: 404 });
  });
}

export async function PUT(request: NextRequest, context: RouteContext) {
  const { slug = [] } = await context.params;
  const route = slug.join("/");

  return withApiAuth(request, async ({ userId }) => {
    if (route === "update") {
      return handleUpdateUser(userId, request);
    }
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  });
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  const { slug = [] } = await context.params;
  const route = slug.join("/");

  return withApiAuth(request, async ({ userId }) => {
    if (route === "delete") {
      try {
        await pool.query('DELETE FROM "user" WHERE user_id = $1', [userId]);
        const res = NextResponse.json(
          { message: "User deleted successfully" },
          { status: 200 },
        );
        res.cookies.set(
          getSessionCookieName(request),
          "",
          getSessionCookieOptions(request, 0),
        );
        return res;
      } catch {
        return NextResponse.json(
          { error: "Failed to delete user" },
          { status: 500 },
        );
      }
    }

    return NextResponse.json({ error: "Not found" }, { status: 404 });
  });
}
