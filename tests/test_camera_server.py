import pytest

from cactus.playground import camera_server as cs


def test_validate_config_accepts_well_formed_data():
    config = {"roles": {"human": ["person"]}, "zones": [{"role": "human", "points": [0.1, 0.2, 0.3, 0.4]}]}
    assert cs._validate_config(config) == config


@pytest.mark.parametrize("bad", [
    {"roles": {}, "zones": []},
    {"roles": {"human": "person"}, "zones": []},
    {"roles": {"human": ["person"]}, "zones": [{"role": "bed", "points": [0, 0, 1, 1]}]},
    {"roles": {"human": ["person"]}, "zones": [{"role": "human", "points": [0, 0, 1]}]},
    {"roles": {"human": ["person"]}, "zones": [{"role": "human", "points": [0, 0, 1, 1.5]}]},
    {"roles": {"human": ["person"]}},
])
def test_validate_config_rejects_malformed_data(bad):
    with pytest.raises(ValueError):
        cs._validate_config(bad)


def test_load_config_returns_default_when_file_is_missing(tmp_path):
    assert cs._load_config(tmp_path / "missing.json") == cs._DEFAULT_CONFIG


def test_load_config_returns_default_when_file_is_corrupt(tmp_path):
    path = tmp_path / "admin_config.json"
    path.write_text("not json", encoding="utf-8")
    assert cs._load_config(path) == cs._DEFAULT_CONFIG


def test_save_and_load_config_round_trips(tmp_path):
    path = tmp_path / "admin_config.json"
    config = {"roles": {"human": ["person"]}, "zones": []}
    cs._save_config(path, config)
    assert cs._load_config(path) == config


def test_save_config_rejects_invalid_config_without_writing(tmp_path):
    path = tmp_path / "admin_config.json"
    with pytest.raises(ValueError):
        cs._save_config(path, {"roles": {}, "zones": []})
    assert not path.exists()
