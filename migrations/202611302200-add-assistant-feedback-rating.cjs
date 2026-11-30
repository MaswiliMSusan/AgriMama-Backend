"use strict";

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn("conversation_messages", "feedback_rating", {
      type: Sequelize.STRING(20),
      allowNull: true,
    });

    await queryInterface.addConstraint("conversation_messages", {
      fields: ["feedback_rating"],
      type: "check",
      name: "conversation_messages_feedback_rating_check",
      where: {
        feedback_rating: ["thumbs_up", "thumbs_down"],
      },
    });
  },

  async down(queryInterface) {
    await queryInterface.removeConstraint(
      "conversation_messages",
      "conversation_messages_feedback_rating_check"
    );

    await queryInterface.removeColumn(
      "conversation_messages",
      "feedback_rating"
    );
  },
};
