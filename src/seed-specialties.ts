import mongoose from 'mongoose';
import { config } from './config';
import { Specialty } from './models/Specialty';

const topicsBySpecialty = {
  'Primary Care / Family Medicine': ['Blood pressure review', 'Diabetes follow-up', 'Persistent fatigue', 'Acute cough or fever', 'Preventive health visit'],
  'Internal Medicine': ['Multiple chronic conditions', 'Unexplained weight change', 'Anemia evaluation', 'Medication reconciliation', 'Post-discharge review'],
  Geriatrics: ['Falls and mobility', 'Memory concerns', 'Polypharmacy review', 'Frailty and nutrition', 'Care planning'],
  'Emergency Medicine': ['Post-emergency follow-up', 'Minor injury review', 'Dehydration follow-up', 'Resolved acute chest symptoms', 'Acute headache follow-up'],
  'Infectious Diseases': ['Recurrent infections', 'Antibiotic follow-up', 'Travel-related illness', 'HIV care follow-up', 'Tuberculosis follow-up'],
  'Preventive Medicine': ['Vaccination consultation', 'Cardiovascular risk review', 'Cancer screening counselling', 'Tobacco cessation', 'Health behavior planning'],
  Cardiology: ['Palpitations', 'Hypertension management', 'Heart failure follow-up', 'Coronary disease review', 'Arrhythmia follow-up'],
  Pulmonology: ['Asthma review', 'COPD follow-up', 'Chronic cough', 'Sleep-related breathing concerns', 'Post-pneumonia review'],
  Gastroenterology: ['Abdominal pain', 'Constipation', 'Diarrhea', 'Reflux symptoms', 'Inflammatory bowel disease follow-up'],
  Hepatology: ['Fatty liver follow-up', 'Hepatitis review', 'Abnormal liver tests', 'Cirrhosis follow-up', 'Jaundice evaluation follow-up'],
  Endocrinology: ['Type 1 diabetes review', 'Type 2 diabetes management', 'Thyroid dysfunction', 'Osteoporosis review', 'Hormonal symptom evaluation'],
  Nephrology: ['Chronic kidney disease', 'Dialysis follow-up', 'Proteinuria evaluation', 'Electrolyte abnormality review', 'Kidney transplant follow-up'],
  Hematology: ['Iron deficiency review', 'Sickle cell disease follow-up', 'Bleeding tendency evaluation', 'Anticoagulation review', 'Blood count abnormalities'],
  Oncology: ['Treatment planning consultation', 'Chemotherapy follow-up', 'Radiotherapy follow-up', 'Cancer survivorship', 'New symptom during cancer care'],
  Rheumatology: ['Inflammatory joint pain', 'Rheumatoid arthritis review', 'Lupus follow-up', 'Gout follow-up', 'Connective tissue disease review'],
  'Allergy & Immunology': ['Allergic rhinitis', 'Food allergy consultation', 'Urticaria follow-up', 'Medication allergy review', 'Recurrent infection assessment'],
  Orthopedics: ['Hip or knee joint pain', 'Fracture follow-up', 'Back and neck pain', 'Sports injury consultation', 'Joint replacement review'],
  'General Surgery': ['Hernia consultation', 'Gallbladder disease review', 'Postoperative wound review', 'Appendectomy follow-up', 'Preoperative counselling'],
  Neurosurgery: ['Spine surgery consultation', 'Post-spinal procedure review', 'Brain lesion consultation', 'Hydrocephalus follow-up', 'Post-head injury specialist review'],
  Urology: ['Lower urinary tract symptoms', 'Kidney stone follow-up', 'Recurrent urinary infections', 'Prostate health consultation', 'Urinary incontinence'],
  'Plastic & Reconstructive Surgery': ['Scar assessment', 'Post-reconstruction review', 'Burn recovery consultation', 'Hand reconstruction follow-up', 'Reconstructive planning'],
  'Vascular Surgery': ['Peripheral arterial disease', 'Varicose veins', 'Aneurysm surveillance', 'Vascular procedure follow-up', 'Chronic limb swelling'],
  'Physical Medicine & Rehabilitation': ['Stroke rehabilitation', 'Spinal injury rehabilitation', 'Musculoskeletal rehabilitation', 'Amputation rehabilitation', 'Chronic disability review'],
  'Pain Medicine': ['Chronic back pain', 'Neuropathic pain', 'Persistent postoperative pain', 'Headache-related pain consultation', 'Multimodal pain follow-up'],
  'Bariatric Surgery': ['Preoperative bariatric consultation', 'Post-bariatric follow-up', 'Nutrition-related concerns', 'Weight regain review', 'Long-term surgical outcomes'],
  Neurology: ['Headache or migraine', 'Epilepsy follow-up', 'Stroke follow-up', 'Peripheral neuropathy', 'Movement disorder review'],
  Psychiatry: ['Depression follow-up', 'Anxiety consultation', 'Bipolar disorder follow-up', 'Trauma-related symptoms', 'Medication review'],
  'Sleep Medicine': ['Insomnia', 'Obstructive sleep apnea review', 'Excessive daytime sleepiness', 'Restless legs symptoms', 'Circadian rhythm concerns'],
  'Addiction Medicine': ['Alcohol use follow-up', 'Tobacco dependence', 'Opioid use disorder follow-up', 'Relapse prevention consultation', 'Co-occurring health concerns'],
  'Obstetrics & Gynecology': ['Antenatal follow-up', 'Menstrual irregularity', 'Pelvic pain', 'Menopause consultation', 'Postpartum review'],
  Pediatrics: ['Growth and development review', 'Childhood asthma review', 'Recurrent childhood infections', 'Nutrition consultation', 'School-age health follow-up'],
  Neonatology: ['Newborn feeding follow-up', 'Prematurity follow-up', 'Neonatal jaundice review', 'Post-NICU consultation', 'Newborn sleep and care questions'],
  'Adolescent Medicine': ['Puberty-related concerns', 'Adolescent nutrition', 'School stress and sleep', 'Chronic illness transition', 'Adolescent preventive visit'],
  'Reproductive Medicine': ['Infertility evaluation', 'Fertility treatment counselling', 'Polycystic ovary syndrome review', 'Fertility preservation consultation', 'Treatment follow-up'],
  Dermatology: ['Eczema and dermatitis', 'Psoriasis follow-up', 'Acne consultation', 'Pigmentation changes', 'Hair and scalp concerns'],
  'Otolaryngology (ENT)': ['Sore throat', 'Hearing loss or tinnitus', 'Sinus symptoms', 'Vertigo', 'Voice changes'],
  Ophthalmology: ['Blurred vision', 'Cataract consultation', 'Glaucoma follow-up', 'Diabetic eye review', 'Dry eye symptoms'],
  'Dentistry / Oral Medicine': ['Tooth pain', 'Gum concerns', 'Oral lesion consultation', 'Post-dental procedure review', 'Jaw discomfort'],
  'Clinical Genetics': ['Family history consultation', 'Genetic test counselling', 'Results review', 'Inherited condition follow-up', 'Reproductive genetic counselling'],
  'Occupational Medicine': ['Work-related musculoskeletal pain', 'Return-to-work consultation', 'Workplace respiratory concerns', 'Work-related skin symptoms', 'Fitness-for-work follow-up'],
  'Palliative Care': ['Symptom burden review', 'Goals-of-care discussion', 'Caregiver support consultation', 'Medication and comfort review', 'Care coordination follow-up'],
  'Sports Medicine': ['Running-related injury', 'Concussion follow-up', 'Tendon pain', 'Exercise-related breathing symptoms', 'Return-to-sport consultation'],
  'Anesthesiology / Perioperative Medicine': ['Pre-anesthesia consultation', 'Perioperative risk review', 'Post-anesthesia follow-up', 'Regional anesthesia counselling', 'Perioperative pain planning'],
  'Thoracic Surgery': ['Lung surgery consultation', 'Post-thoracic surgery review', 'Pleural disease consultation', 'Chest wall condition review', 'Preoperative recovery planning'],
  'Colorectal Surgery': ['Hemorrhoid consultation', 'Anal fissure review', 'Colorectal procedure follow-up', 'Stoma care consultation', 'Colorectal disease counselling'],
} satisfies Record<string, readonly string[]>;

async function seedSpecialties() {
  await mongoose.connect(config.MONGODB_URI);
  const specialties = Object.entries(topicsBySpecialty);
  const result = await Specialty.bulkWrite(specialties.map(([name, examples]) => ({
    updateOne: { filter: { name }, update: { $setOnInsert: { name, examples } }, upsert: true },
  })));
  console.log(`Specialty catalogue ready: ${specialties.length} specialties with examples; inserted ${result.upsertedCount}, already present ${result.matchedCount}.`);
  await mongoose.disconnect();
}

seedSpecialties().catch(async error => {
  console.error(error);
  await mongoose.disconnect();
  process.exitCode = 1;
});
