-- Brand Studio (the "Ad Studio" thread; docs/ad-studio/BUILD.md in the tradvio-ops repo).
-- NOT APPLIED. Additive only: two new tables, nothing existing is changed. Applied only on the owner's yes.
-- studio_brands: the thing a person works in (name, line, colours, logo, products, presenters).
-- studio_brand_films: a storyboard the director wrote for a brand, then the film made from it by one priced order
-- (the job is in studio_jobs, options.brand_film; a film's state is read back from its job).
CREATE TABLE IF NOT EXISTS public.studio_brands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 2 AND 60),
  line text CHECK (line IS NULL OR length(line) <= 80),
  colors jsonb NOT NULL DEFAULT '[]'::jsonb,            -- up to two "#rrggbb"
  logo_asset_id uuid,                                    -- a library picture (studio_assets), see-through background
  products jsonb NOT NULL DEFAULT '[]'::jsonb,           -- [{ asset_id, name }]: library pictures the Products tool read
  presenters jsonb NOT NULL DEFAULT '[]'::jsonb,         -- [{ id, asset_id, name, cast_id }]: Clone8's made-up Cast only
  voice_id text,                                         -- a narrator voice of the brand's own, if any
  mine_at timestamptz,                                   -- when the person confirmed the brand is theirs to advertise
  state text NOT NULL DEFAULT 'live' CHECK (state IN ('live', 'removed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_brands_user ON public.studio_brands (user_id, updated_at DESC) WHERE state = 'live';

CREATE TABLE IF NOT EXISTS public.studio_brand_films (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brand_id uuid NOT NULL REFERENCES public.studio_brands (id),
  user_id uuid NOT NULL,
  format text NOT NULL CHECK (format IN ('one_take', 'launch_film')),
  title text NOT NULL,
  brief text,
  seconds integer NOT NULL CHECK (seconds BETWEEN 4 AND 60),
  aspect text NOT NULL CHECK (aspect IN ('16:9', '9:16')),
  tier text NOT NULL CHECK (tier IN ('standard', 'best')),
  look text NOT NULL,
  voice_over boolean NOT NULL DEFAULT false,
  music boolean NOT NULL DEFAULT true,
  ai_label boolean NOT NULL DEFAULT true,
  outline jsonb NOT NULL,                                -- the storyboard (and a one-take's 3D layout)
  state text NOT NULL DEFAULT 'outline' CHECK (state IN ('outline', 'making', 'ready', 'failed', 'removed')),
  credits_quoted integer,
  credits_charged integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS studio_brand_films_brand ON public.studio_brand_films (brand_id, created_at DESC) WHERE state <> 'removed';
CREATE INDEX IF NOT EXISTS studio_brand_films_user ON public.studio_brand_films (user_id, updated_at DESC);

-- the server only (service role), as every Studio table
ALTER TABLE public.studio_brands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.studio_brand_films ENABLE ROW LEVEL SECURITY;
CREATE POLICY studio_brands_service_only ON public.studio_brands FOR ALL TO service_role USING (true) WITH CHECK (true);
CREATE POLICY studio_brand_films_service_only ON public.studio_brand_films FOR ALL TO service_role USING (true) WITH CHECK (true);
REVOKE ALL ON public.studio_brands FROM anon, authenticated;
REVOKE ALL ON public.studio_brand_films FROM anon, authenticated;
