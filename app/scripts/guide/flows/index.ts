import type { Flow } from "../flow";
import { addEvent } from "./add-event";
import { addIdea } from "./add-idea";
import { addPhoto } from "./add-photo";
import { addRestaurant } from "./add-restaurant";
import { answerProposal } from "./answer-proposal";
import { changeDay } from "./change-day";
import { logBooking } from "./log-booking";
import { questionAboutIdea } from "./question-about-idea";
import { tripLife } from "./trip-life";

/** Every flow of the guide, in the order the index lists them. */
export const FLOWS: Flow[] = [addIdea, addRestaurant, addPhoto, addEvent, changeDay, logBooking, answerProposal, questionAboutIdea, tripLife];
