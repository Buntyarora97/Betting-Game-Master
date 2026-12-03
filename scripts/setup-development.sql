-- Development only: run after the imported backend's first startup.
-- Its table initializer omits this column required by the existing schema.
ALTER TABLE transactions
  ADD COLUMN IF NOT EXISTS fee_amount DECIMAL(10,2) NOT NULL DEFAULT 0;
