// A tile-grid world map: one square per country, laid out roughly where the country is. A
// cartogram needs no geometry library and every country stays clickable at any size (F17 §12.2).
// "." is an empty cell. The grid is 34 columns wide and 18 rows high.
const ROWS: readonly string[] = [
  '. . . . . . . . . GL . . IS',
  '. . . . . . . . . . . . . . NO SE FI',
  '. . . CA . . . . . . . . IE GB DK EE LV RU',
  '. . . US . . . . . . . . . NL DE PL LT BY . KZ . . MN',
  '. . . . . . . . . . . . BE LU CZ SK UA MD . UZ KG . CN KP',
  '. . MX . . . . . . . . PT FR CH AT HU RO RS GE TM TJ . . KR JP',
  '. . GT BZ . . . . . . . ES AD LI SI HR BA BG AM AZ AF . NP BT . TW',
  '. . SV HN . CU . . . . . . MC SM MT ME MK TR SY IR PK IN BD MM . HK',
  '. . NI CR . JM HT DO . . . . . . AL GR CY LB IQ KW . LK . TH LA VN',
  '. . PA . . . BS . . . MA DZ TN LY EG IL JO SA AE OM . . KH . PH',
  '. . . CO VE GY SR . . MR ML NE TD SD ER YE QA BH . . . MY BN . PW',
  '. . . EC . . . . . SN BF NG CM CF SS ET DJ SO . . . . SG . . GU',
  '. . . PE BR . . . . GM GN SL LR CI GH TG BJ GA CG UG KE . . . ID TL PG',
  '. . . BO PY . . . . GW . . . . GQ ST CD RW BI TZ . . . . . . SB',
  '. . . CL AR UY . . . . . . . . AO ZM MW MZ KM . . . . AU FJ VU',
  '. . . . . . . . . . . . . . NA BW ZW MG MU . . . . . NC',
  '. . . . . . . . . . . . . . . ZA LS SZ . . . . . . . NZ',
];

export type Tile = { code: string; column: number; row: number };

export const TILES: readonly Tile[] = ROWS.flatMap((line, row) =>
  line
    .split(' ')
    .flatMap((token, column): Tile[] => (token === '.' ? [] : [{ code: token, column, row }])),
);

export const MAP_COLUMNS = Math.max(...TILES.map((tile) => tile.column)) + 1;
export const MAP_ROWS = ROWS.length;
