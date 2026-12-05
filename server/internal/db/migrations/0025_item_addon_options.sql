-- A dish can offer only some of an add-on group's choices. NULL: all of them.
ALTER TABLE item_modifier_groups ADD COLUMN option_ids uuid[];
