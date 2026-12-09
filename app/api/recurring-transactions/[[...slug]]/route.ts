import { NextRequest, NextResponse } from "next/server";
import pool from "../../../../lib/db/pool";
import { withApiAuth } from "../../../../lib/api-auth";

const ALLOWED_RECURRING_COLUMNS: Record<string, string> = {
  description: "description",
  type: "type",
  amount: "amount",
  category: "category",
  frequency: "frequency",
  repeatDay: '"repeatDay"',
  endDate: '"endDate"',
  isActive: '"isActive"',
};

type RouteContext = { params: Promise<{ slug?: string[] }> };

export async function GET(request: NextRequest, context: RouteContext) {
  const { slug = [] } = await context.params;
  const route = slug.join("/");

  return withApiAuth(request, async ({ userId }) => {
    if (route === "") {
      try {
        const { rows } = await pool.query(
          'SELECT * FROM "recurring_transaction" WHERE user_id = $1',
          [userId],
        );
        return NextResponse.json(rows, { status: 200 });
      } catch {
        return NextResponse.json(
          { error: "Failed to fetch recurring transactions" },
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
          `INSERT INTO "recurring_transaction" (description, type, amount, category, frequency, "repeatDay", "endDate", "isActive", user_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
          [
            body.description,
            body.type,
            body.amount,
            body.category,
            body.frequency,
            body.repeatDay,
            body.endDate,
            body.isActive,
            userId,
          ],
        );
        return NextResponse.json(
          { message: "Recurring transaction created", data: rows[0] },
          { status: 201 },
        );
      } catch (error) {
        console.error("Pg insert error:", error);
        return NextResponse.json(
          { error: "Failed to create recurring transaction" },
          { status: 500 },
        );
      }
    }

    if (route === "delete") {
      try {
        const { rowCount } = await pool.query(
          'DELETE FROM "recurring_transaction" WHERE rec_trans_id = $1 AND user_id = $2 RETURNING *',
          [body.recTransId, userId],
        );
        if (rowCount === 0) {
          return NextResponse.json(
            { error: "Recurring transaction not found" },
            { status: 404 },
          );
        }
        return NextResponse.json(
          { message: "Recurring transaction deleted successfully" },
          { status: 200 },
        );
      } catch (error) {
        console.error("Pg delete error:", error);
        return NextResponse.json(
          { error: "Failed to delete recurring transaction" },
          { status: 500 },
        );
      }
    }

    if (route === "update") {
      try {
        const { recTransId, ...updateFields } = body;
        const setParts: string[] = [];
        const values: unknown[] = [recTransId, userId];
        let paramIdx = 3;

        for (const [key, val] of Object.entries(updateFields)) {
          const col = ALLOWED_RECURRING_COLUMNS[key];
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
          `UPDATE "recurring_transaction" SET ${setParts.join(", ")} WHERE rec_trans_id = $1 AND user_id = $2 RETURNING *`,
          values,
        );
        if (rowCount === 0) {
          return NextResponse.json(
            { error: "Recurring transaction not found" },
            { status: 404 },
          );
        }
        return NextResponse.json(
          { message: "Recurring transaction updated", data: rows },
          { status: 200 },
        );
      } catch (error) {
        console.error("Pg update error:", error);
        return NextResponse.json(
          { error: "Failed to update recurring transaction" },
          { status: 500 },
        );
      }
    }

    return NextResponse.json({ error: "Not found" }, { status: 404 });
  });
}
