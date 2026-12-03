-- Development only: run after the imported backend's first startup.
-- Its table initializer omits this column required by the existing schema.
ALTER TABLE transactions
  ADD COLUMN IF NOT EXISTS fee_amount DECIMAL(10,2) NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS transactions_deposit_reference_id_unique
  ON transactions (reference_id)
  WHERE type = 'deposit' AND reference_id IS NOT NULL;
