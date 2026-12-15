"""Version-bound annotations, not recognition rules or approvals by the plant.

The disposition below was visually cross-checked against the end view and
longitudinal section of figure 1. Keys are (page, baseline start x/y in
unrotated CropBox points from top left, literal designation, hole count).
Never transfer an annotation to a similarly named drawing, revision or view.
"""

_REVIEWED = {
    "8272b77318e5cd7ce2d8ba6bf9c30f19379553b08b87a5929d8fb8e8db608454": {
        (1, (664.44, 325.20), "M5-6H", 7): {
            "group": "G05а", "hole_type": "through", "bolt_circle_mm": 99,
            "description": "Наружный ряд: нижняя выноска, канал во фланце на разрезе сквозной.",
        },
        (1, (709.92, 313.44), "M5-6H", 7): {
            "group": "G05б", "hole_type": "blind", "bolt_circle_mm": 38.6,
            "description": "Внутренний ряд: правая выноска; от торца до границы резьбы 15 мм, "
                           "до начала конуса 20 мм. Это не длина полного профиля и не ход метчика.",
        },
        (1, (482.88, 206.52), "M12-6H", None): {
            "group": "G06", "hole_type": "blind",
            "description": "Осевое отверстие справа. До границы резьбы 24 мм, до начала конуса 35 мм; "
                           "это не рабочий ход метчика.",
        },
        (1, (328.32, 272.88), "M48×1,5-6g", None): {
            "group": "G07", "hole_type": None,
            "description": "Наружный участок у сечения А–А. Сверьте очерёдность обработки резьбы и двух пазов.",
        },
    }
}


def annotation(digest, page, position, designation, count):
    match = _REVIEWED.get(digest, {}).get((page, position, designation, count))
    if match:
        return {**match, "document_sha256": digest, "source": "Сверенная разметка, рис. 1, исполнение 00"}
    return None
