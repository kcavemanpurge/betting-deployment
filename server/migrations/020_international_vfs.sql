INSERT INTO football_leagues_2627 (league_code, league_name, country, season) VALUES
    ('UCL', 'UEFA Champions League', 'Europe', '2026/2027'),
    ('UEL', 'UEFA Europa League', 'Europe', '2026/2027'),
    ('CWC', 'FIFA Club World Cup', 'World', '2026/2027'),
    ('UNL', 'UEFA Nations League', 'Europe', '2026/2027'),
    ('AFCON', 'Africa Cup of Nations', 'Africa', '2026/2027')
ON CONFLICT (league_code) DO UPDATE
SET league_name = EXCLUDED.league_name,
    country = EXCLUDED.country,
    season = EXCLUDED.season;

INSERT INTO football_teams_2627 (league_code, team_name, sim_rating) VALUES
    ('UCL', 'Real Madrid', 91), ('UCL', 'Manchester City', 90),
    ('UCL', 'Bayern Munich', 89), ('UCL', 'Paris Saint-Germain', 88),
    ('UCL', 'Barcelona', 88), ('UCL', 'Arsenal', 87),
    ('UCL', 'Inter Milan', 87), ('UCL', 'Liverpool', 88),
    ('UEL', 'AS Roma', 85), ('UEL', 'Tottenham Hotspur', 86),
    ('UEL', 'Ajax', 84), ('UEL', 'Olympique Lyonnais', 84),
    ('UEL', 'FC Porto', 86), ('UEL', 'Sevilla', 85),
    ('UEL', 'SC Freiburg', 83), ('UEL', 'Atalanta', 86),
    ('CWC', 'Real Madrid', 91), ('CWC', 'Al Hilal', 85),
    ('CWC', 'Manchester City', 90), ('CWC', 'Fluminense', 83),
    ('CWC', 'Boca Juniors', 82), ('CWC', 'Al Ahly', 82),
    ('CWC', 'Wydad AC', 79), ('CWC', 'Urawa Red Diamonds', 79),
    ('UNL', 'Portugal', 88), ('UNL', 'Spain', 89),
    ('UNL', 'France', 90), ('UNL', 'Germany', 87),
    ('UNL', 'Netherlands', 87), ('UNL', 'Italy', 86),
    ('UNL', 'Croatia', 86), ('UNL', 'Belgium', 86),
    ('AFCON', 'Nigeria', 86), ('AFCON', 'Senegal', 87),
    ('AFCON', 'Morocco', 88), ('AFCON', 'Egypt', 85),
    ('AFCON', 'Algeria', 84), ('AFCON', 'Ivory Coast', 85),
    ('AFCON', 'Ghana', 82), ('AFCON', 'Cameroon', 84)
ON CONFLICT (league_code, team_name) DO UPDATE
SET sim_rating = EXCLUDED.sim_rating;
