-- Track when a resource request was cancelled so reliability scoring can distinguish
-- cancellations before vs after 7 days without altering responded_at semantics or history.
ALTER TABLE public.resource_requests
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
