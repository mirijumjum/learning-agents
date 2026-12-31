"""What the bot says by itself, in the language of each person."""

from __future__ import annotations

TEXTS = {
    "es": {
        "hello": "Hola. Pregúntame lo que quieras o pídeme un **Excel**, un **Word**, un **PDF** o un **PowerPoint**. Puedes enviarme archivos: "
        "datos (.csv o .xlsx) o textos (.pdf, .docx o .txt).\n\nRecuerdo la conversación durante {hours} horas; escribe **nuevo** para empezar de cero.",
        "forgotten": "Hecho, empezamos de cero.",
        "personal": "Solo respondo en el chat personal: escríbeme ahí.",
        "stranger": "Solo puedo ayudar a la gente de la empresa.",
        "got": "Tengo {files}. ¿Qué quieres que haga?",
        "table": "**{name}** ({rows} filas: {columns})",
        "text": "**{name}** ({words} palabras)",
        "searching": "Busco en los documentos de la empresa: *{words}*",
        "sources": "Documentos leídos:",
        "nothing": "No he encontrado documentos sobre eso entre los que tú puedes abrir.",
        "not_allowed": "No puedo buscar en los documentos: Teams no me ha dado tu permiso. Si sigue pasando, avisa a quien administra Teams.",
        "making": "Voy a preparar el documento. Puede tardar un poco.",
        "ready": "Aquí lo tienes: [{name}]({url})\n\nEl enlace funciona durante {minutes} minutos.",
        "check": "Revisa estas cifras: las ha escrito el modelo y no están en tus datos: {figures}",
        "failed": "No he podido hacerlo. {why}",
        "unread": "No he podido leer {name}. {why}",
        "unavailable": "El servicio no responde. Prueba otra vez en unos minutos.",
        "other": "Las imágenes no puedo verlas. Leo archivos .csv, .xlsx, .pdf, .docx, .txt y .md.",
    },
    "en": {
        "hello": "Hello. Ask me anything, or ask me for an **Excel**, a **Word**, a **PDF** or a **PowerPoint**. You can send me files: data "
        "(.csv or .xlsx) or texts (.pdf, .docx or .txt).\n\nI remember the conversation for {hours} hours; write **new** to start again.",
        "forgotten": "Done, we start again.",
        "personal": "I only answer in the personal chat: write to me there.",
        "stranger": "I can only help the people of the company.",
        "got": "I have {files}. What do you want me to do?",
        "table": "**{name}** ({rows} rows: {columns})",
        "text": "**{name}** ({words} words)",
        "searching": "I am searching the documents of the company: *{words}*",
        "sources": "Documents I read:",
        "nothing": "I found no documents about that among those you can open.",
        "not_allowed": "I cannot search the documents: Teams did not give me your permission. If it goes on, tell who manages Teams.",
        "making": "I am going to prepare the document. It may take a while.",
        "ready": "Here it is: [{name}]({url})\n\nThe link works for {minutes} minutes.",
        "check": "Check these figures: the model wrote them and they are not in your data: {figures}",
        "failed": "I could not do it. {why}",
        "unread": "I could not read {name}. {why}",
        "unavailable": "The service does not answer. Try again in a few minutes.",
        "other": "I cannot see images. I read .csv, .xlsx, .pdf, .docx, .txt and .md files.",
    },
}


def texts_for(activity: dict) -> dict[str, str]:
    """In Spanish to who has Teams in Spanish, and in English to the others."""
    return TEXTS["es" if str(activity.get("locale") or "").lower().startswith("es") else "en"]
