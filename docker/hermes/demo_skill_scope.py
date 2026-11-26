"""Keep the runnable skills of a demo profile within its reviewed role scope."""

import os
from pathlib import Path
import re
from tempfile import mkdtemp


def manifest_skill_names(files):
    return {match[1] for relative in files
            if (match := re.fullmatch(r"skills/([a-z0-9-]+)/SKILL\.md", relative))}


def configure_skill_sources(config, *, auto_load=()):
    settings = {
        "auto_load": list(auto_load),
        "external_dirs": [],
        "create_dir": "",
        "project_discovery": False,
        "trusted_project_dirs": [],
        "inline_shell": False,
    }
    skills = config.get("skills")
    if not isinstance(skills, dict):
        skills = config["skills"] = {}
    skills.update(settings)


def archive_unscoped_skills(home, allowed, owner):
    """Remove unrelated packages from search without deleting files or overwriting backups."""
    active = home / "skills"
    research = active / "research"
    for directory in (active, research):
        if directory.is_symlink() or (directory.exists() and not directory.is_dir()):
            raise ValueError("The demo skill root must be a real directory")
    if not active.exists():
        return

    # Leave Hermes' regular metadata in place. Any aliases and packages below
    # these two roots are collected by the skill index, regardless of category.
    unscoped = [item for item in active.iterdir() if item != research
                and not (item.name.startswith(".") and item.is_file() and not item.is_symlink())]
    if research.exists():
        for item in research.iterdir():
            if not item.is_symlink() and ((item.name in allowed and item.is_dir())
                                         or (item.name == "DESCRIPTION.md" and item.is_file())):
                continue
            unscoped.append(item)
    if not unscoped:
        return

    archive = home / "demo-inactive-skills"
    if archive.is_symlink() or (archive.exists() and not archive.is_dir()):
        raise ValueError("The inactive demo skill archive must be a real directory")
    archive.mkdir(mode=0o700, exist_ok=True)
    batch = Path(mkdtemp(prefix="skills-", dir=archive))
    archive_research = batch / "research"
    archive_research.mkdir(mode=0o700)
    if os.geteuid() == 0:
        for directory in (archive, batch, archive_research):
            os.chown(directory, owner.pw_uid, owner.pw_gid)
    for original in unscoped:
        original.rename(batch / original.relative_to(active))
