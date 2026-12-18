import db from '../config/db.js';

// ---------- helpers ----------

// undefined / null / '' -> default
const d = (v, def = null) => (v === undefined || v === null || v === '' ? def : v);

// array, single object, JSON string, null -> always an array
const toArray = (v) => {
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch { return []; }
  }
  if (Array.isArray(v)) return v;
  return v && typeof v === 'object' ? [v] : [];
};

// Insert one row using [column, default] spec
const insertRow = async (conn, table, schemeId, src, spec, extra = {}) => {
  const cols = ['scheme_id', ...Object.keys(extra), ...spec.map(([c]) => c)];
  const vals = [schemeId, ...Object.values(extra), ...spec.map(([c, def]) => d(src[c], def))];
  const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`;
  await conn.execute(sql, vals);
};

// ---------- column specs: [column, default] ----------

const A1_METHOD = [
  ['forecast_method', 'arith'], ['user_growth_rate', 1.5], ['comm_year', 2028],
  ['inter_yrs', 15], ['ult_yrs', 30], ['no_decline', true],
];

const A2_DEMAND = [
  ['lpcd', 55], ['float_pct', 0], ['float_lpcd', 25], ['loss_pct', 15], ['other_demand_mld', 0],
  ['mdd_factor', 1], ['wash_pct', 5], ['peak_override', 0], ['supply_hours', 24], ['pph', 5],
  ['fhtc_lpm', 10], ['sim_pct', 10], ['residual_head_m', 5], ['max_static_head_m', 60],
  ['grav_hours', 24], ['sto_mbt_pct', 25], ['sto_del_pct', 25], ['sto_sec_pct', 33],
  ['retention_min', 30], ['motor_margin_pct', 15],
];

const A3_SOURCE = [
  ['src_name', null], ['src_min_rl', null], ['src_yield', null], ['src_mode', 'pumped'],
  ['raw_hours', 16], ['raw_len', null], ['raw_low_rl', null], ['raw_loss_pct', 3],
  ['raw_work_pumps', 1], ['raw_standby_pumps', 1], ['raw_eff_pump', 65], ['raw_eff_motor', 90],
  ['raw_days', 3], ['raw_depth', 4], ['raw_land', null], ['raw_footprint', 60],
  ['wtp_name', null], ['wtp_inlet_rl', null], ['wtp_hours', 24],
];

const A4_STAGE = [
  ['stage_number', null], ['system_name', null], ['lwl_rl', null], ['fsl_rl', null],
  ['hours', 16], ['work_pumps', 1], ['standby_pumps', 1], ['eff_pump', 65], ['eff_motor', 90],
  ['loss_pct', 3], ['line_share', null], ['sump_on', false],
];

const A6_SECTOR = [
  ['direction_number', null], ['direction_name', null], ['direction_used', false],
  ['main_len', null], ['main_low_rl', null], ['sector_name', null], ['present_pop', null],
  ['bed_rl', null], ['depth', 4], ['feed_len', null], ['feed_low_rl', null],
  ['crit_len', null], ['crit_rl', null], ['low_rl', null], ['fraction', 1],
];

const A7_PARAMS = [
  ['pipe_c_val', 110], ['minor_pct', 10], ['min_nb_mm', 50], ['v_rising', 1.5], ['v_gravity', 2],
  ['v_dist', 1.5], ['surge_rising', 30], ['surge_grav', 20], ['shutoff_factor', 1.2],
  ['yield_gi', 195], ['yield_ms', 235], ['fos', 2], ['test_gi', 5], ['eta_erw', 0.9],
  ['eta_spiral', 0.9], ['allow_gi', 1], ['allow_ms', 1.5], ['max_gi_bar', 7], ['max_erw_bar', 8],
  ['max_spiral_bar', 10], ['spiral_from_mm', 300], ['api_allowed', true], ['api_max_grade', 'X60'],
  ['api_f', 0.72], ['api_e', 1], ['api_allow', 1.5], ['api_min_dt', 20], ['prefer_heavy', true],
];

const OUTCOME = [
  ['projected_pop', null], ['design_discharge_lps', null], ['tdh_meters', null],
  ['main_pipe_diameter_mm', null], ['total_motor_power_kw', null], ['estimated_cost_inr', null],
];

// ---------- insert all child tables of a scheme ----------

const insertChildren = async (conn, schemeId, payload) => {
  const {
    scheme_population = {},
    demand_criteria = {},
    sources_wtp,
    pumping_systems = {},
    tanks_distribution = {},
    hydraulic_assumptions = {},
    output_results = {},
  } = payload;

  // A1
  await insertRow(conn, 'scheme_a1_method', schemeId, scheme_population, A1_METHOD);
  for (const p of toArray(scheme_population.populations)) {
    await conn.execute(
      `INSERT INTO scheme_a1_populations (scheme_id, year_val, population, is_projected)
       VALUES (?, ?, ?, ?)`,
      [schemeId, p.year_val, p.population, d(p.is_projected, false)]
    );
  }

  // A2
  await insertRow(conn, 'scheme_a2_demands', schemeId, demand_criteria, A2_DEMAND);

  // A3
  for (const s of toArray(sources_wtp)) {
    await insertRow(conn, 'scheme_a3_sources', schemeId, s, A3_SOURCE);
  }

  // A4 (arrangement / stages_count / sump1_hours are repeated on every stage row)
  const pumpMeta = {
    arrangement: d(pumping_systems.arrangement, 'series'),
    stages_count: d(pumping_systems.stages_count, 1),
    sump1_hours: d(pumping_systems.sump1_hours, 24),
  };
  for (const st of toArray(pumping_systems.stages)) {
    await insertRow(conn, 'scheme_a4_pumps', schemeId, st, A4_STAGE, pumpMeta);
  }

  // A6 (one row per sector; a direction with no sectors still gets one row)
  for (const dir of toArray(tanks_distribution.directions)) {
    const sectors = toArray(dir.sectors);
    for (const sec of sectors.length ? sectors : [{}]) {
      await insertRow(conn, 'scheme_a6_sectors', schemeId, { ...dir, ...sec }, A6_SECTOR);
    }
  }

  // A7
  await insertRow(conn, 'scheme_a7_parameters', schemeId, hydraulic_assumptions, A7_PARAMS);

  // Final outcome
  await insertRow(conn, 'schemes_final_outcome', schemeId, output_results, OUTCOME);
};

// ---------- 1. Save a complete scheme ----------

export const saveDprTool1Scheme = async (schemePayload) => {
  const { user_id, scheme_population = {} } = schemePayload;
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [res] = await conn.execute(
      `INSERT INTO schemes (user_id, scheme_name, district) VALUES (?, ?, ?)`,
      [d(user_id), scheme_population.scheme_name, d(scheme_population.district)]
    );
    const schemeId = res.insertId;

    await insertChildren(conn, schemeId, schemePayload);

    await conn.commit();
    return { insertId: schemeId };
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
};

// ---------- 2. List all schemes (dashboard) ----------

export const getDprTool1Schemes = async () => {
  const [rows] = await db.execute(`
    SELECT s.id, s.scheme_name, s.district, s.created_at,
           o.projected_pop, o.design_discharge_lps, o.tdh_meters,
           o.main_pipe_diameter_mm, o.total_motor_power_kw, o.estimated_cost_inr
    FROM schemes s
    LEFT JOIN schemes_final_outcome o ON o.scheme_id = s.id
    ORDER BY s.id DESC`);
  return rows;
};

// ---------- 3. Fetch one scheme (same shape that save expects) ----------

export const getDprTool1SchemeById = async (id) => {
  const [schemes] = await db.execute(`SELECT * FROM schemes WHERE id = ?`, [id]);
  if (schemes.length === 0) return null;

  const q = async (sql) => (await db.execute(sql, [id]))[0];
  const method = await q(`SELECT * FROM scheme_a1_method WHERE scheme_id = ?`);
  const populations = await q(`SELECT * FROM scheme_a1_populations WHERE scheme_id = ? ORDER BY year_val`);
  const demands = await q(`SELECT * FROM scheme_a2_demands WHERE scheme_id = ?`);
  const sources = await q(`SELECT * FROM scheme_a3_sources WHERE scheme_id = ? ORDER BY id`);
  const pumps = await q(`SELECT * FROM scheme_a4_pumps WHERE scheme_id = ? ORDER BY stage_number`);
  const sectorRows = await q(`SELECT * FROM scheme_a6_sectors WHERE scheme_id = ? ORDER BY direction_number, id`);
  const params = await q(`SELECT * FROM scheme_a7_parameters WHERE scheme_id = ?`);
  const outcome = await q(`SELECT * FROM schemes_final_outcome WHERE scheme_id = ?`);

  // group flat sector rows back into directions[].sectors[]
  const dirMap = new Map();
  for (const r of sectorRows) {
    const key = r.direction_number ?? `row${r.id}`;
    if (!dirMap.has(key)) {
      dirMap.set(key, {
        direction_number: r.direction_number,
        direction_name: r.direction_name,
        direction_used: !!r.direction_used,
        main_len: r.main_len,
        main_low_rl: r.main_low_rl,
        sectors: [],
      });
    }
    if (r.sector_name !== null || r.present_pop !== null) {
      dirMap.get(key).sectors.push({
        sector_name: r.sector_name, present_pop: r.present_pop, bed_rl: r.bed_rl,
        depth: r.depth, feed_len: r.feed_len, feed_low_rl: r.feed_low_rl,
        crit_len: r.crit_len, crit_rl: r.crit_rl, low_rl: r.low_rl, fraction: r.fraction,
      });
    }
  }

  const first = pumps[0] || {};
  return {
    scheme: schemes[0],
    scheme_population: { ...(method[0] || {}), populations },
    demand_criteria: demands[0] || {},
    sources_wtp: sources,
    pumping_systems: {
      arrangement: first.arrangement ?? 'series',
      stages_count: first.stages_count ?? 1,
      sump1_hours: first.sump1_hours ?? 24,
      stages: pumps,
    },
    tanks_distribution: { directions: [...dirMap.values()] },
    hydraulic_assumptions: params[0] || {},
    output_results: outcome[0] || {},
  };
};

// ---------- 4. Update a scheme (replace all child rows) ----------

export const updateDprTool1Scheme = async (id, schemePayload) => {
  const { scheme_population = {} } = schemePayload;
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();

    const [res] = await conn.execute(
      `UPDATE schemes SET scheme_name = ?, district = ? WHERE id = ?`,
      [scheme_population.scheme_name, d(scheme_population.district), id]
    );
    if (res.affectedRows === 0) {
      await conn.rollback();
      return false;
    } 

    for (const t of [
      'scheme_a1_method', 'scheme_a1_populations', 'scheme_a2_demands', 'scheme_a3_sources',
      'scheme_a4_pumps', 'scheme_a6_sectors', 'scheme_a7_parameters', 'schemes_final_outcome',
    ]) {
      await conn.execute(`DELETE FROM ${t} WHERE scheme_id = ?`, [id]);
    }

    await insertChildren(conn, id, schemePayload);

    await conn.commit();
    return true;
  } catch (error) {
    await conn.rollback();
    throw error;
  } finally {
    conn.release();
  }
};

// ---------- 5. Delete a scheme (children removed by ON DELETE CASCADE) ----------

export const deleteDprTool1Scheme = async (id) => {
  const [result] = await db.execute(`DELETE FROM schemes WHERE id = ?`, [id]);
  return result.affectedRows > 0;
};