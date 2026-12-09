import { NextRequest, NextResponse } from "next/server";
import pool from "../../../../lib/db/pool";
import { withApiAuth } from "../../../../lib/api-auth";

const ALLOWED_TRANSACTION_COLUMNS: Record<string, string> = {
  description: "description",
  type: "type",
  amount: "amount",
  dateTime: '"dateTime"',
  category: "category",
};

function formatTransaction(tx: Record<string, unknown>) {
  return {
    transId: tx.trans_id || tx.transId,
    description: tx.description,
    type: tx.type,
    amount: tx.amount,
    dateTime: tx.dateTime,
    category: tx.category,
    userId: tx.user_id || tx.userId,
  };
}

type RouteContext = { params: Promise<{ slug?: string[] }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const { slug = [] } = await context.params;
  const route = slug.join("/");

  return withApiAuth(request, async ({ userId }) => {
    if (route === "") {
      try {
        const { rows } = await pool.query(
          'SELECT * FROM "transaction" WHERE user_id = $1 ORDER BY "dateTime" DESC',
          [userId],
        );
        return NextResponse.json(rows.map(formatTransaction), { status: 200 });
      } catch {
        return NextResponse.json(
          { error: "Failed to fetch transactions" },
          { status: 500 },
        );
      }
    }

    if (route === "monthly-transactions") {
      const type = request.nextUrl.searchParams.get("type") || "";
      const currentYear = new Date().getFullYear();
      try {
        const { rows } = await pool.query(
          `SELECT "dateTime", amount FROM "transaction"
           WHERE user_id = $1 AND type = $2 AND "dateTime" >= $3`,
          [userId, type, new Date(`${currentYear}-01-01T00:00:00`)],
        );

        const sums: Record<string, number> = {};
        rows.forEach((row) => {
          const month = new Date(row.dateTime).toLocaleString("en-GB", {
            month: "short",
            year: "numeric",
          });
          sums[month] = (sums[month] || 0) + Number(row.amount);
        });

        const sorted = Object.fromEntries(
          Object.entries(sums).sort(([a], [b]) =>
            new Date(a) > new Date(b) ? 1 : -1,
          ),
        );
        return NextResponse.json(sorted, { status: 200 });
      } catch {
        return NextResponse.json(
          { error: "Failed to fetch monthly transactions" },
          { status: 500 },
        );
      }
    }

    if (route === "yearly-transactions") {
      const type = request.nextUrl.searchParams.get("type") || "";
      try {
        const { rows } = await pool.query(
          'SELECT "dateTime", amount FROM "transaction" WHERE user_id = $1 AND type = $2',
          [userId, type],
        );

        const sums: Record<string, number> = {};
        rows.forEach((row) => {
          const year = new Date(row.dateTime).toLocaleString("en-GB", {
            year: "numeric",
          });
          sums[year] = (sums[year] || 0) + Number(row.amount);
        });

        const sorted = Object.fromEntries(
          Object.entries(sums).sort(([a], [b]) =>
            new Date(a) > new Date(b) ? 1 : -1,
          ),
        );
        return NextResponse.json(sorted, { status: 200 });
      } catch {
        return NextResponse.json(
          { error: "Failed to fetch yearly transactions" },
          { status: 500 },
        );
      }
    }

    if (route === "month-transactions") {
      const type = request.nextUrl.searchParams.get("type") || "";
      const now = new Date();
      const currentYear = now.getFullYear();
      const currentMonth = String(now.getMonth() + 1).padStart(2, "0");
      try {
        const { rows } = await pool.query(
          `SELECT "dateTime", amount FROM "transaction"
           WHERE user_id = $1 AND type = $2 AND "dateTime" >= $3`,
          [
            userId,
            type,
            new Date(`${currentYear}-${currentMonth}-01T00:00:00`),
          ],
        );

        const sums: Record<string, number> = {};
        rows.forEach((row) => {
          const day = new Date(row.dateTime).toLocaleString("en-GB", {
            day: "2-digit",
            month: "short",
            year: "numeric",
          });
          sums[day] = (sums[day] || 0) + Number(row.amount);
        });

        const sorted = Object.fromEntries(
          Object.entries(sums).sort(([a], [b]) =>
            new Date(a) > new Date(b) ? 1 : -1,
          ),
        );
        return NextResponse.json(sorted, { status: 200 });
      } catch {
        return NextResponse.json(
          { error: "Failed to fetch month transactions" },
          { status: 500 },
        );
      }
    }

    if (route === "category-expenses-monthly") {
      const now = new Date();
      const year = now.getFullYear();
      const month = String(now.getMonth() + 1).padStart(2, "0");
      const start = `${year}-${month}-01T00:00:00`;
      const nextMonth = new Date(year, now.getMonth() + 1, 1);
      const end = `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, "0")}-01T00:00:00`;

      try {
        const { rows } = await pool.query(
          `SELECT category, amount FROM "transaction"
           WHERE user_id = $1 AND type = 'expense' AND "dateTime" >= $2 AND "dateTime" < $3`,
          [userId, new Date(start), new Date(end)],
        );

        const categorySums: Record<string, number> = {};
        rows.forEach((row) => {
          if (!row.category || row.category.trim() === "") return;
          const key = row.category.trim().toLowerCase();
          categorySums[key] = (categorySums[key] || 0) + Number(row.amount);
        });

        const result: Record<string, number> = {};
        rows.forEach((row) => {
          if (!row.category || row.category.trim() === "") return;
          const trimmed = row.category.trim();
          const key = trimmed.toLowerCase();
          if (!(trimmed in result)) {
            result[trimmed] = categorySums[key];
          }
        });

        return NextResponse.json(result, { status: 200 });
      } catch {
        return NextResponse.json(
          { error: "Failed to fetch category expenses for current month" },
          { status: 500 },
        );
      }
    }

    if (route === "todays-expenses") {
      const now = new Date();
      const year = now.getFullYear();
      const month = String(now.getMonth() + 1).padStart(2, "0");
      const day = String(now.getDate()).padStart(2, "0");
      const start = `${year}-${month}-${day}T00:00:00`;
      const end = `${year}-${month}-${day}T23:59:59`;

      try {
        const { rows } = await pool.query(
          `SELECT amount FROM "transaction"
           WHERE user_id = $1 AND type = 'expense' AND "dateTime" >= $2 AND "dateTime" <= $3`,
          [userId, new Date(start), new Date(end)],
        );
        const total = rows.reduce(
          (sum: number, row: { amount?: number }) =>
            sum + (Number(row.amount) || 0),
          0,
        );
        return NextResponse.json({ total }, { status: 200 });
      } catch {
        return NextResponse.json(
          { error: "Failed to fetch today's expenses" },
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
    const body = await request.json().catch(() => ({}));

    if (route === "create") {
      try {
        const { rows } = await pool.query(
          `INSERT INTO "transaction" (description, type, amount, "dateTime", category, user_id)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
          [
            body.description,
            body.type,
            body.amount,
            body.dateTime,
            body.category,
            userId,
          ],
        );
        return NextResponse.json(
          { message: "Transaction created", data: rows[0] },
          { status: 201 },
        );
      } catch (error) {
        console.error("Pg insert error:", error);
        return NextResponse.json(
          { error: "Failed to create transaction" },
          { status: 500 },
        );
      }
    }

    if (route === "delete") {
      try {
        const { rows, rowCount } = await pool.query(
          'DELETE FROM "transaction" WHERE trans_id = $1 AND user_id = $2 RETURNING *',
          [body.transId, userId],
        );
        if (rowCount === 0) {
          return NextResponse.json(
            { error: "Transaction not found" },
            { status: 404 },
          );
        }
        return NextResponse.json(rows, { status: 200 });
      } catch {
        return NextResponse.json(
          { error: "Failed to delete transaction" },
          { status: 500 },
        );
      }
    }

    if (route === "update") {
      try {
        const { transId, ...updateFields } = body;
        const setParts: string[] = [];
        const values: unknown[] = [transId, userId];
        let paramIdx = 3;

        for (const [key, val] of Object.entries(updateFields)) {
          const col = ALLOWED_TRANSACTION_COLUMNS[key];
          if (!col) continue;
          setParts.push(`${col} = $${paramIdx}`);
          values.push(val);
          paramIdx++;
        }

        if (setParts.length === 0) {
          return NextResponse.json(
            { error: "No valid fields to update" },
            { status: 400 },
          );
        }

        const { rows, rowCount } = await pool.query(
          `UPDATE "transaction" SET ${setParts.join(", ")} WHERE trans_id = $1 AND user_id = $2 RETURNING *`,
          values,
        );

        if (rowCount === 0) {
          return NextResponse.json(
            { error: "Transaction not found" },
            { status: 404 },
          );
        }

        return NextResponse.json(rows, { status: 200 });
      } catch {
        return NextResponse.json(
          { error: "Failed to update transaction" },
          { status: 500 },
        );
      }
    }

    if (route === "filter") {
      try {
        const {
          description,
          type,
          amount,
          amountDirection,
          dateTime,
          dateDirection,
          category,
        } = body;
        const numOfTrx = body.numOfTrx || 5;

        const whereClauses: string[] = ["user_id = $1"];
        const values: unknown[] = [userId];
        let paramIndex = 2;

        if (description) {
          whereClauses.push(`description ILIKE $${paramIndex}`);
          values.push(`%${description}%`);
          paramIndex++;
        }
        if (type) {
          whereClauses.push(`type = $${paramIndex}`);
          values.push(type);
          paramIndex++;
        }
        if (category && Array.isArray(category) && category.length > 0) {
          const catParams = category
            .map((_: unknown, i: number) => `$${paramIndex + i}`)
            .join(", ");
          whereClauses.push(`category IN (${catParams})`);
          values.push(...category);
          paramIndex += category.length;
        }
        if (amount) {
          if (amountDirection === "equal") {
            whereClauses.push(`amount = $${paramIndex}`);
            values.push(amount);
            paramIndex++;
          } else if (amountDirection === "greater") {
            whereClauses.push(`amount > $${paramIndex}`);
            values.push(amount);
            paramIndex++;
          } else if (amountDirection === "less") {
            whereClauses.push(`amount < $${paramIndex}`);
            values.push(amount);
            paramIndex++;
          }
        }
        if (dateTime) {
          if (dateDirection === "on") {
            whereClauses.push(
              `"dateTime" >= $${paramIndex} AND "dateTime" < $${paramIndex + 1}`,
            );
            values.push(new Date(dateTime), new Date(`${dateTime}T23:59:59`));
            paramIndex += 2;
          } else if (dateDirection === "before") {
            whereClauses.push(`"dateTime" < $${paramIndex}`);
            values.push(new Date(dateTime));
            paramIndex++;
          } else if (dateDirection === "after") {
            whereClauses.push(`"dateTime" > $${paramIndex}`);
            values.push(new Date(dateTime));
            paramIndex++;
          }
        }

        const sql = `SELECT * FROM "transaction" WHERE ${whereClauses.join(" AND ")} ORDER BY "dateTime" DESC LIMIT $${paramIndex}`;
        values.push(numOfTrx);

        const { rows } = await pool.query(sql, values);
        return NextResponse.json(rows.map(formatTransaction), { status: 200 });
      } catch (error) {
        console.error("Pg fetch error:", error);
        return NextResponse.json(
          { error: "Failed to filter transactions" },
          { status: 500 },
        );
      }
    }

    return NextResponse.json({ error: "Not found" }, { status: 404 });
  });
}
