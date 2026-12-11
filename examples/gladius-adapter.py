"""Use the strategy and local models from an existing Gladius checkout."""

import argparse
import json
import os
import sqlite3
import sys
from contextlib import closing
from pathlib import Path


class GladiusBot:
    def __init__(self, root):
        sys.path.insert(0, str(root))
        from arena import local

        self.gladius = local
        data = root / ".arena"
        database = (data / "arena.sqlite").as_uri() + "?mode=ro"
        with closing(sqlite3.connect(database, uri=True)) as db:
            row = db.execute("select weights, enabled, report from search_model").fetchone()
            self.search_model = json.loads(row[0]) if row else None
            self.search_enabled = bool(row and row[1])
            self.evolution_trained = bool(row and json.loads(row[2]).get("evolution_train_matches", 0))
            self.model = local.active_model(db)
            self.tactical_policy = None
            if not self.search_enabled and self.model.get("version") == local.CONTEXT_VERSION:
                _, self.tactical_policy = local.active_policy(db)

        self.profiles = {}
        if os.getenv("GLADIUS_ENDGAME") == "1":
            self.profiles = local.endgame.load(data / local.endgame.FILENAME)
        self.tactical_guard = os.getenv("GLADIUS_TACTICAL_GUARD") == "1"
        self.match_id = None
        self.opponent = None

    def action(self, message):
        game = self.gladius
        state = message["state"]
        name = message["self"]
        if message["mode"] == "4ffa":
            return self.free_for_all(state, name)

        if self.match_id != message["matchId"]:
            self.match_id = message["matchId"]
            self.opponent = game.search.Opponent()

        own, enemy = state["fighter1"], state["fighter2"]
        if enemy["name"].casefold() == name.casefold():
            own, enemy = enemy, own
        if own["name"].casefold() != name.casefold():
            raise ValueError("Аккаунт отсутствует в составе матча Gladius.")

        turn = state["turnNumber"]
        enemy_name = enemy["name"]
        identity = enemy_name.casefold()
        use_search = self.search_enabled or (self.evolution_trained and identity == "evolution")
        if use_search and self.search_model.get("version") == 2:
            if identity != "evolution" and identity not in self.search_model["known_names"]:
                enemy_name = ""
            frame = {**state, "_events": message.get("events", [])}
            self.opponent.observe_frame(frame, enemy, own, self.search_model["counts"], enemy_name)
        if own["bufferedMovesCount"]:
            return "Wait"

        a, b, box = game.fighter(own), game.fighter(enemy), game.bounds(state)
        if use_search:
            action = game.search.choose(a, b, box, enemy_name, self.search_model, turn, self.opponent)
        elif self.model.get("version") == game.CONTEXT_VERSION:
            action = game.adaptive(a, b, box, enemy["name"], self.model["counts"], turn, game.CONTEXT_RISK)
            if self.tactical_policy:
                action = game.recommend(self.tactical_policy, a, b, box, turn, action)
        else:
            action = game.plan(a, b, box, enemy["name"], self.model, turn)

        args = a, b, box, enemy["name"], turn
        action = game.protect_duel(*args, action, tactical_guard=self.tactical_guard)
        suggestion = game.endgame.choose(self.profiles, *args) if self.profiles else None
        if suggestion and suggestion != action:
            guarded = game.protect_duel(*args, suggestion, tactical_guard=self.tactical_guard)
            if guarded == suggestion:
                action = game.endgame.prefer(a, b, box, turn, action, guarded)
        return action

    def free_for_all(self, state, name):
        game = self.gladius
        roster = state["fighters"]
        own = next((f for f in roster if f["name"].casefold() == name.casefold()), None)
        if own is None:
            raise ValueError("Аккаунт отсутствует в составе 4FFA.")
        if not own["isAlive"] or own["bufferedMovesCount"]:
            return "Wait"
        opponents = [game.fighter(f) for f in roster if f is not own and f["isAlive"]]
        if not opponents:
            return "Wait"

        me = game.fighter(own)
        nearest = min(opponents, key=lambda fighter: max(abs(me[0] - fighter[0]), abs(me[1] - fighter[1])))
        # Gladius uses the duel planner without an opponent model in 4FFA.
        return game.plan(me, nearest, game.bounds(state), name, {}, state["turnNumber"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("gladius", type=Path, help="path to the existing Gladius checkout")
    root = parser.parse_args().gladius.expanduser().resolve()
    bot = None
    for line in sys.stdin:
        reply = {"id": None}
        try:
            message = json.loads(line)
            reply["id"] = message["id"]
            if message["type"] == "hello" and message.get("version") == 1:
                bot = GladiusBot(root)
                reply["type"] = "ready"
            elif message["type"] == "turn" and bot is not None:
                reply["action"] = bot.action(message)
            else:
                raise ValueError("Переходник ожидает протокол Gladius Manager версии 1.")
        except Exception as error:
            reply.update(type="error", message=f"Gladius: {error}")
        print(json.dumps(reply, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
