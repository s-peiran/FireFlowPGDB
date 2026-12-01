import { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import pool from '../db/pool';
import { Transaction, FilteredTransaction } from '../models/transaction';

const ALLOWED_TRANSACTION_COLUMNS: Record<string, string> = {
  description: 'description',
  type: 'type',
  amount: 'amount',
  dateTime: '"dateTime"',
  category: 'category',
};

export const getAllTransactions = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub;
  try {
    const { rows: data } = await pool.query(
      'SELECT * FROM "transaction" WHERE user_id = $1 ORDER BY "dateTime" DESC',
      [userId]
    );

    res.status(200).json(
      data.map((tx: any) => ({
        transId: tx.trans_id || tx.transId,
        description: tx.description,
        type: tx.type,
        amount: tx.amount,
        dateTime: tx.dateTime,
        category: tx.category,
        userId: tx.user_id || tx.userId,
      }))
    );
  } catch {
    res.status(500).json({ error: 'Failed to fetch transactions' });
  }
};

export const createTransaction = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub;
  const newTransaction: Transaction = req.body;

  try {
    const { rows } = await pool.query(
      `INSERT INTO "transaction" (description, type, amount, "dateTime", category, user_id) 
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [
        newTransaction.description,
        newTransaction.type,
        newTransaction.amount,
        newTransaction.dateTime,
        newTransaction.category,
        userId,
      ]
    );
    res.status(201).json({ message: 'Transaction created', data: rows[0] });
  } catch (error) {
    console.error('Pg insert error:', error);
    res.status(500).json({ error: 'Failed to create transaction' });
  }
};

export const deleteTransaction = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub;
  try {
    const { transId } = req.body;

    const { rows, rowCount } = await pool.query(
      'DELETE FROM "transaction" WHERE trans_id = $1 AND user_id = $2 RETURNING *',
      [transId, userId]
    );

    if (rowCount === 0) {
      res.status(404).json({ error: 'Transaction not found' });
      return;
    }

    res.status(200).json(rows);
  } catch {
    res.status(500).json({ error: 'Failed to delete transaction' });
  }
};

export const updateTransaction = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub;
  try {
    const { transId, ...updateFields } = req.body as Transaction;

    const setParts: string[] = [];
    const values: any[] = [transId, userId];
    let paramIdx = 3;

    for (const [key, val] of Object.entries(updateFields)) {
      const col = ALLOWED_TRANSACTION_COLUMNS[key];
      if (!col) continue;
      setParts.push(`${col} = $${paramIdx}`);
      values.push(val);
      paramIdx++;
    }

    if (setParts.length === 0) {
      res.status(400).json({ error: 'No valid fields to update' });
      return;
    }

    const { rows, rowCount } = await pool.query(
      `UPDATE "transaction" SET ${setParts.join(', ')} WHERE trans_id = $1 AND user_id = $2 RETURNING *`,
      values
    );

    if (rowCount === 0) {
      res.status(404).json({ error: 'Transaction not found' });
      return;
    }

    res.status(200).json(rows);
  } catch {
    res.status(500).json({ error: 'Failed to update transaction' });
  }
};

export const getFilterTransactions = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub;
  let {
    description,
    type,
    amount,
    amountDirection,
    dateTime,
    dateDirection,
    category,
    numOfTrx,
  }: FilteredTransaction = req.body;

  try {
    numOfTrx = numOfTrx || 5;

    const whereClauses: string[] = ['user_id = $1'];
    const values: any[] = [userId];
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
      const catParams = category.map((_, i) => `$${paramIndex + i}`).join(', ');
      whereClauses.push(`category IN (${catParams})`);
      values.push(...category);
      paramIndex += category.length;
    }

    if (amount) {
      if (amountDirection === 'equal') {
        whereClauses.push(`amount = $${paramIndex}`);
        values.push(amount);
        paramIndex++;
      } else if (amountDirection === 'greater') {
        whereClauses.push(`amount > $${paramIndex}`);
        values.push(amount);
        paramIndex++;
      } else if (amountDirection === 'less') {
        whereClauses.push(`amount < $${paramIndex}`);
        values.push(amount);
        paramIndex++;
      }
    }

    if (dateTime) {
      if (dateDirection === 'on') {
        whereClauses.push(`"dateTime" >= $${paramIndex} AND "dateTime" < $${paramIndex + 1}`);
        values.push(new Date(dateTime), new Date(dateTime + 'T23:59:59'));
        paramIndex += 2;
      } else if (dateDirection === 'before') {
        whereClauses.push(`"dateTime" < $${paramIndex}`);
        values.push(new Date(dateTime));
        paramIndex++;
      } else if (dateDirection === 'after') {
        whereClauses.push(`"dateTime" > $${paramIndex}`);
        values.push(new Date(dateTime));
        paramIndex++;
      }
    }

    const whereStr = whereClauses.join(' AND ');
    const sql = `SELECT * FROM "transaction" WHERE ${whereStr} ORDER BY "dateTime" DESC LIMIT $${paramIndex}`;
    values.push(numOfTrx);

    const { rows: data } = await pool.query(sql, values);

    res.status(200).json(
      data.map((tx: any) => ({
        transId: tx.trans_id || tx.transId,
        description: tx.description,
        type: tx.type,
        amount: tx.amount,
        dateTime: tx.dateTime,
        category: tx.category,
        userId: tx.user_id || tx.userId,
      }))
    );
  } catch (error) {
    console.error('Pg fetch error:', error);
    res.status(500).json({ error: 'Failed to filter transactions' });
  }
};

export const getMonthlyTransactions = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub;
  const type = req.query.type as string;
  const currentYear = new Date().getFullYear();

  try {
    const { rows: data } = await pool.query(
      `SELECT "dateTime", amount FROM "transaction" 
       WHERE user_id = $1 AND type = $2 AND "dateTime" >= $3`,
      [userId, type, new Date(`${currentYear}-01-01T00:00:00`)]
    );

    let monthlySums: Record<string, number> = {};
    data.forEach((row: any) => {
      const month = new Date(row.dateTime).toLocaleString('en-GB', {
        month: 'short',
        year: 'numeric',
      });
      monthlySums[month] = (monthlySums[month] || 0) + Number(row.amount);
    });

    const sortedEntries = Object.entries(monthlySums).sort(([a], [b]) =>
      new Date(a) > new Date(b) ? 1 : -1
    );
    monthlySums = Object.fromEntries(sortedEntries);

    res.status(200).json(monthlySums);
  } catch {
    res.status(500).json({ error: 'Failed to fetch monthly transactions' });
  }
};

export const getYearlyTransactions = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub;
  const type = req.query.type as string;

  try {
    const { rows: data } = await pool.query(
      `SELECT "dateTime", amount FROM "transaction" WHERE user_id = $1 AND type = $2`,
      [userId, type]
    );

    let yearlySum: Record<string, number> = {};
    data.forEach((row: any) => {
      const year = new Date(row.dateTime).toLocaleString('en-GB', { year: 'numeric' });
      yearlySum[year] = (yearlySum[year] || 0) + Number(row.amount);
    });

    const sortedEntries = Object.entries(yearlySum).sort(([a], [b]) =>
      new Date(a) > new Date(b) ? 1 : -1
    );
    yearlySum = Object.fromEntries(sortedEntries);

    res.status(200).json(yearlySum);
  } catch {
    res.status(500).json({ error: 'Failed to fetch yearly transactions' });
  }
};

export const getMonthTransactions = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub;
  const type = req.query.type as string;
  const currentYear = new Date().getFullYear();
  const currentMonth = String(new Date().getMonth() + 1).padStart(2, '0');

  try {
    const { rows: data } = await pool.query(
      `SELECT "dateTime", amount FROM "transaction" 
       WHERE user_id = $1 AND type = $2 AND "dateTime" >= $3`,
      [userId, type, new Date(`${currentYear}-${currentMonth}-01T00:00:00`)]
    );

    let monthSum: Record<string, number> = {};
    data.forEach((row: any) => {
      const day = new Date(row.dateTime).toLocaleString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
      monthSum[day] = (monthSum[day] || 0) + Number(row.amount);
    });

    const sortedEntries = Object.entries(monthSum).sort(([a], [b]) =>
      new Date(a) > new Date(b) ? 1 : -1
    );
    monthSum = Object.fromEntries(sortedEntries);

    res.status(200).json(monthSum);
  } catch {
    res.status(500).json({ error: 'Failed to fetch month transactions' });
  }
};

export const getCurrentMonthCategoryExpenses = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub;
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const start = `${year}-${month}-01T00:00:00`;
  const nextMonth = new Date(year, now.getMonth() + 1, 1);
  const end = `${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, '0')}-01T00:00:00`;

  try {
    const { rows: data } = await pool.query(
      `SELECT category, amount FROM "transaction" 
       WHERE user_id = $1 AND type = 'expense' AND "dateTime" >= $2 AND "dateTime" < $3`,
      [userId, new Date(start), new Date(end)]
    );

    const categorySums: Record<string, number> = {};
    data.forEach((row: any) => {
      if (!row.category || row.category.trim() === '') return;
      const key = row.category.trim().toLowerCase();
      categorySums[key] = (categorySums[key] || 0) + Number(row.amount);
    });

    const result: Record<string, number> = {};
    data.forEach((row: any) => {
      if (!row.category || row.category.trim() === '') return;
      const key = row.category.trim().toLowerCase();
      if (!(row.category.trim() in result)) {
        result[row.category.trim()] = categorySums[key];
      }
    });

    res.status(200).json(result);
  } catch {
    res.status(500).json({ error: 'Failed to fetch category expenses for current month' });
  }
};

export const getTodaysExpenses = async (req: Request, res: Response) => {
  const userId = (req.user as jwt.JwtPayload).sub;
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const start = `${year}-${month}-${day}T00:00:00`;
  const end = `${year}-${month}-${day}T23:59:59`;

  try {
    const { rows: data } = await pool.query(
      `SELECT amount FROM "transaction" 
       WHERE user_id = $1 AND type = 'expense' AND "dateTime" >= $2 AND "dateTime" <= $3`,
      [userId, new Date(start), new Date(end)]
    );

    const total = data.reduce((sum: number, row: any) => sum + (Number(row.amount) || 0), 0);
    res.status(200).json({ total });
  } catch {
    res.status(500).json({ error: "Failed to fetch today's expenses" });
  }
};
